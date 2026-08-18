import { NextRequest, NextResponse } from 'next/server';

// Gate the destructive / data-exfiltration routes behind a shared admin token so
// the collection server can be exposed on a public VPS. The participant-facing
// write routes (complete-task, upload-recording POST, tasks, validate-participant)
// stay open — they require a valid pre-seeded participantId — so the extension
// needs no token.
//
// GET /api/upload-recording is the exception: it *serves back* a participant's
// screen recording, so it is gated even though its sibling POST is not. The
// annotation editor's primary source is the local IndexedDB copy stashed by the
// offscreen recorder, so gating the GET only removes a fallback.
//
// Behavior:
//   - STUDY_ADMIN_TOKEN set   -> gated routes require it (Bearer header or ?token=).
//   - STUDY_ADMIN_TOKEN unset + production -> gated routes are DENIED (fail closed),
//     so a misconfigured VPS never exposes reset/export/admin by accident.
//   - STUDY_ADMIN_TOKEN unset + development -> allowed, so local `next dev` admin
//     use keeps working without setup.

// Paths gated for every method.
const ALWAYS_GATED = [/^\/api\/reset$/, /^\/api\/export$/, /^\/api\/admin(\/|$)/];
// Paths gated only for the listed methods.
const METHOD_GATED: { pattern: RegExp; methods: string[] }[] = [
  { pattern: /^\/api\/upload-recording$/, methods: ['GET', 'HEAD'] },
];

function requiresToken(pathname: string, method: string): boolean {
  if (ALWAYS_GATED.some((re) => re.test(pathname))) return true;
  return METHOD_GATED.some((r) => r.pattern.test(pathname) && r.methods.includes(method));
}

export function middleware(req: NextRequest) {
  // Let CORS preflight through; the actual request is still checked.
  if (req.method === 'OPTIONS') return NextResponse.next();

  if (!requiresToken(req.nextUrl.pathname, req.method)) return NextResponse.next();

  const token = process.env.STUDY_ADMIN_TOKEN;
  const isProd = process.env.NODE_ENV === 'production';

  if (!token) {
    if (isProd) {
      return NextResponse.json(
        { error: 'This route is disabled: STUDY_ADMIN_TOKEN is not configured on the server.' },
        { status: 503 },
      );
    }
    return NextResponse.next(); // dev convenience
  }

  const auth = req.headers.get('authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const query = req.nextUrl.searchParams.get('token') || '';
  const provided = bearer || query;

  if (provided !== token) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/api/reset', '/api/export', '/api/admin/:path*', '/api/upload-recording'],
};
