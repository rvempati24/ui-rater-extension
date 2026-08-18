import { NextRequest, NextResponse } from 'next/server';

// Gate the destructive / data-exfiltration routes behind a shared admin token so
// the collection server can be exposed on a public VPS. The participant-facing
// data routes (complete-task, upload-recording, tasks, validate-participant, …)
// stay open — they already require a valid pre-seeded participantId — so the
// extension needs no token and no code change.
//
// Behavior:
//   - STUDY_ADMIN_TOKEN set   -> admin routes require it (Bearer header or ?token=).
//   - STUDY_ADMIN_TOKEN unset + production -> admin routes are DENIED (fail closed),
//     so a misconfigured VPS never exposes reset/export/admin by accident.
//   - STUDY_ADMIN_TOKEN unset + development -> allowed, so local `next dev` admin
//     use keeps working without setup.
export function middleware(req: NextRequest) {
  // Let CORS preflight through; the actual request is still checked.
  if (req.method === 'OPTIONS') return NextResponse.next();

  const token = process.env.STUDY_ADMIN_TOKEN;
  const isProd = process.env.NODE_ENV === 'production';

  if (!token) {
    if (isProd) {
      return NextResponse.json(
        { error: 'Admin routes are disabled: STUDY_ADMIN_TOKEN is not configured on the server.' },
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
  matcher: ['/api/reset', '/api/export', '/api/admin/:path*'],
};
