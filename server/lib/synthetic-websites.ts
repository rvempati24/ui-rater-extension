import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { SYNTHETIC_WEBSITES_DIR, SYNTHETIC_SITES_CONFIG_PATH } from '@/lib/paths';
import { TrialConfigEntry } from '@/types';

interface TrialTaskConfig {
  slug: string;
  group: string;
  task_prompt: string;
  site_url?: string;
}

interface ArtifactJobResponse {
  operation: {
    operationId: string;
    status: string;
    result?: {
      websiteArtifactId: string;
      websiteAcquisitionId?: string;
    };
    error?: {
      code?: string;
      message?: string;
    } | null;
  };
}

interface DeploymentResponse {
  deployment: {
    baseUrl: string;
  };
}

type WebsiteSourceRequest =
  | {
    kind: 'local';
    path: string;
    taskFile?: string;
  }
  | {
    kind: 'huggingface';
    repoId: string;
    revision?: string;
    website?: string;
    selector?: string;
    site?: string;
    model?: string;
    seed?: string;
  };

interface PreparedWebsiteSource {
  source: WebsiteSourceRequest;
  startPath?: string;
  cleanup?: () => Promise<void>;
}

interface SyntheticWebsiteProvider {
  prepareWebsiteSource(task: TrialTaskConfig): Promise<PreparedWebsiteSource>;
}

const WEBSITE_SERVICE_URL = (process.env.WEBSITE_SERVICE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');
const SYNTHETIC_WEBSITE_PROVIDER = (process.env.SYNTHETIC_WEBSITE_PROVIDER || 'local').trim().toLowerCase();
const LOCAL_SYNTHETIC_REPO_ROOT = path.resolve(process.env.LOCAL_SYNTHETIC_WEBSITE_REPO_ROOT || SYNTHETIC_WEBSITES_DIR);
const POLL_TIMEOUT_MS = 8000;
const POLL_INTERVAL_MS = 200;

// mind2web provider: sites are hosted on the VPS; we just fetch the URL list from
// the VPS API (token stays here in the server env, never in the extension).
const MIND2WEB_API_URL = (process.env.MIND2WEB_API_URL || '').replace(/\/$/, '');
const MIND2WEB_API_TOKEN = process.env.MIND2WEB_API_TOKEN || '';
// Task slugs that don't match a hosted site name 1:1.
const MIND2WEB_ALIASES: Record<string, string> = {
  booking: 'booking.com',
};
// How many (site, task) pairs a synthetic session contains.
const SYNTHETIC_TASK_COUNT = Number(process.env.SYNTHETIC_TASK_COUNT || '15');

// Deterministic per-participant RNG so a participant always gets the same random
// selection (idempotent even if trials are regenerated).
function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seededShuffle<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

interface Mind2webSite { site: string; url: string; }
let mind2webCache: { at: number; sites: Mind2webSite[] } | null = null;

async function fetchMind2webSites(): Promise<Mind2webSite[]> {
  if (!MIND2WEB_API_URL) {
    throw new Error('MIND2WEB_API_URL is required when SYNTHETIC_WEBSITE_PROVIDER=mind2web');
  }
  if (mind2webCache && Date.now() - mind2webCache.at < 5000) return mind2webCache.sites;
  const headers: Record<string, string> = {};
  if (MIND2WEB_API_TOKEN) headers.Authorization = `Bearer ${MIND2WEB_API_TOKEN}`;
  const res = await fetch(`${MIND2WEB_API_URL}/api/mind2web/status`, { headers, cache: 'no-store' });
  if (!res.ok) throw new Error(`mind2web API returned ${res.status}`);
  const data = await res.json() as { sites?: Mind2webSite[] };
  const sites = Array.isArray(data.sites) ? data.sites : [];
  if (sites.length === 0) throw new Error('mind2web API reported no hosted sites (is hosting started?)');
  mind2webCache = { at: Date.now(), sites };
  return sites;
}

function resolveMind2webUrl(slug: string, sites: Mind2webSite[]): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const bySite = new Map(sites.map((s) => [s.site, s.url]));
  if (bySite.has(slug)) return bySite.get(slug)!;
  const alias = MIND2WEB_ALIASES[slug];
  if (alias && bySite.has(alias)) return bySite.get(alias)!;
  const byNorm = new Map(sites.map((s) => [norm(s.site), s.url]));
  if (byNorm.has(norm(slug))) return byNorm.get(norm(slug))!;
  const starts = sites.filter((s) => norm(s.site).startsWith(norm(slug)));
  if (starts.length === 1) return starts[0].url;
  return null;
}

async function getMind2webTaskUrl(task: TrialTaskConfig): Promise<string> {
  const sites = await fetchMind2webSites();
  const url = resolveMind2webUrl(task.slug, sites);
  if (!url) {
    const names = sites.map((s) => s.site).sort().join(', ');
    throw new Error(`No hosted mind2web site for task "${task.slug}". Available: ${names}`);
  }
  return appendStartPath(url, '/');
}

function appendStartPath(baseUrl: string, startPath = '/'): string {
  const url = new URL(baseUrl);
  url.pathname = startPath.startsWith('/') ? startPath : `/${startPath}`;
  return url.toString();
}

async function assertFileExists(filePath: string, label: string): Promise<void> {
  const stat = await fs.stat(filePath).catch(() => undefined);
  if (!stat?.isFile()) {
    throw new Error(`${label} not found: ${filePath}`);
  }
}

async function postJson<T>(url: string, body: unknown, idempotencyKey: string): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || data?.error || `Website service returned ${response.status}`);
  }
  return data as T;
}

async function pollOperation(operationId: string): Promise<ArtifactJobResponse['operation']> {
  const started = Date.now();
  while (Date.now() - started < POLL_TIMEOUT_MS) {
    const response = await fetch(`${WEBSITE_SERVICE_URL}/api/v1/artifact-jobs/${encodeURIComponent(operationId)}`, {
      cache: 'no-store',
    });
    const data = await response.json() as ArtifactJobResponse;
    const op = data.operation;
    if (op.status === 'succeeded') return op;
    if (op.status === 'failed_retryable' || op.status === 'failed_terminal') {
      throw new Error(op.error?.message || 'Synthetic website artifact job failed');
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for website service artifact job ${operationId}`);
}

class LocalSyntheticWebsiteProvider implements SyntheticWebsiteProvider {
  async prepareWebsiteSource(task: TrialTaskConfig): Promise<PreparedWebsiteSource> {
    const bundleDir = path.join(LOCAL_SYNTHETIC_REPO_ROOT, task.slug);
    const taskFile = path.join(bundleDir, 'trials-config.json');
    await assertFileExists(path.join(bundleDir, 'dist', 'index.html'), 'Local synthetic website entrypoint');
    await assertFileExists(taskFile, 'Local synthetic website task file');

    return {
      source: {
        kind: 'local',
        path: bundleDir,
        taskFile,
      },
      startPath: '/',
    };
  }
}

class HuggingFaceSyntheticWebsiteProvider implements SyntheticWebsiteProvider {
  async prepareWebsiteSource(task: TrialTaskConfig): Promise<PreparedWebsiteSource> {
    const repoId = process.env.SYNTHETIC_HF_REPO_ID?.trim();
    if (!repoId) {
      throw new Error('SYNTHETIC_HF_REPO_ID is required when SYNTHETIC_WEBSITE_PROVIDER=huggingface');
    }

    return {
      source: {
        kind: 'huggingface',
        repoId,
        revision: process.env.SYNTHETIC_HF_REVISION?.trim() || undefined,
        website: process.env.SYNTHETIC_HF_WEBSITE?.trim() || task.group || task.slug,
        selector: process.env.SYNTHETIC_HF_SELECTOR?.trim() || undefined,
        site: process.env.SYNTHETIC_HF_SITE?.trim() || task.slug,
        model: process.env.SYNTHETIC_HF_MODEL?.trim() || undefined,
        seed: process.env.SYNTHETIC_HF_SEED?.trim() || undefined,
      },
      startPath: '/',
    };
  }
}

// Which synthetic provider is active (the tasks route uses this to decide whether
// synthetic mode is VPS-driven).
export const SYNTHETIC_PROVIDER = SYNTHETIC_WEBSITE_PROVIDER;

interface Mind2webSiteTask { prompt: string; slug?: string; start_path?: string; }
interface Mind2webSiteFull { site: string; url: string; tasks?: Mind2webSiteTask[]; }
let mind2webTasksCache: { at: number; sites: Mind2webSiteFull[] } | null = null;

async function readCuratedSites(): Promise<string[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(SYNTHETIC_SITES_CONFIG_PATH, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : parsed?.sites;
    return Array.isArray(list) ? list.filter((s: unknown): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

async function fetchMind2webSitesWithTasks(): Promise<Mind2webSiteFull[]> {
  if (!MIND2WEB_API_URL) {
    throw new Error('MIND2WEB_API_URL is required when SYNTHETIC_WEBSITE_PROVIDER=mind2web');
  }
  if (mind2webTasksCache && Date.now() - mind2webTasksCache.at < 600000) return mind2webTasksCache.sites;
  const headers: Record<string, string> = {};
  if (MIND2WEB_API_TOKEN) headers.Authorization = `Bearer ${MIND2WEB_API_TOKEN}`;
  const res = await fetch(`${MIND2WEB_API_URL}/api/mind2web/status?tasks=1`, { headers, cache: 'no-store' });
  if (!res.ok) throw new Error(`mind2web API returned ${res.status}`);
  const data = await res.json() as { sites?: Mind2webSiteFull[] };
  const sites = Array.isArray(data.sites) ? data.sites : [];
  if (sites.length === 0) throw new Error('mind2web API reported no hosted sites (is hosting started?)');
  mind2webTasksCache = { at: Date.now(), sites };
  return sites;
}

// Build the synthetic task set: from the curated pool (synthetic-sites.json),
// pick up to SYNTHETIC_TASK_COUNT random sites, and one random task within each.
// Selection is seeded by participantId so it's stable per participant.
// `synthetic-sites.json` is the eligibility POOL; leave it empty/absent to draw
// from ALL hosted sites.
export async function getSyntheticSiteConfigs(participantId: string): Promise<TrialConfigEntry[]> {
  const sites = await fetchMind2webSitesWithTasks();
  const withTasks = sites.filter((s) => Array.isArray(s.tasks) && s.tasks.length > 0);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const byExact = new Map(withTasks.map((s) => [s.site, s]));
  const byNorm = new Map(withTasks.map((s) => [norm(s.site), s]));

  // Resolve the eligible pool (curated names -> hosted sites, else all hosted).
  const curated = await readCuratedSites();
  let pool: Mind2webSiteFull[];
  if (curated.length > 0) {
    const seen = new Set<string>();
    pool = [];
    for (const name of curated) {
      const match = byExact.get(name)
        ?? (MIND2WEB_ALIASES[name] ? byExact.get(MIND2WEB_ALIASES[name]) : undefined)
        ?? byNorm.get(norm(name));
      if (match && !seen.has(match.site)) { seen.add(match.site); pool.push(match); }
    }
  } else {
    pool = withTasks;
  }
  if (pool.length === 0) {
    throw new Error('No curated synthetic sites are hosted (check synthetic-sites.json vs VPS /status).');
  }

  const rng = mulberry32(hashSeed(participantId || 'default'));
  const chosen = seededShuffle(pool, rng).slice(0, SYNTHETIC_TASK_COUNT);

  return chosen.map((site) => {
    const tasks = site.tasks!;
    const task = tasks[Math.floor(rng() * tasks.length)];
    return {
      slug: site.site,
      group: site.site,
      plain_app: site.site,
      task_prompt: task.prompt,
      site_url: appendStartPath(site.url, task.start_path || '/'),
      defects: [],
      suggested_flows: [],
    };
  });
}

function createSyntheticWebsiteProvider(): SyntheticWebsiteProvider {
  switch (SYNTHETIC_WEBSITE_PROVIDER) {
    case 'local':
      return new LocalSyntheticWebsiteProvider();
    case 'huggingface':
      return new HuggingFaceSyntheticWebsiteProvider();
    default:
      throw new Error(`Unsupported SYNTHETIC_WEBSITE_PROVIDER: ${SYNTHETIC_WEBSITE_PROVIDER}`);
  }
}

export async function getSyntheticTaskUrl(task: TrialTaskConfig): Promise<string> {
  // The VPS already hosts these sites; just resolve the public URL and return it.
  if (SYNTHETIC_WEBSITE_PROVIDER === 'mind2web') {
    return getMind2webTaskUrl(task);
  }

  const provider = createSyntheticWebsiteProvider();
  const prepared = await provider.prepareWebsiteSource(task);
  const suffix = crypto.createHash('sha256')
    .update(`${SYNTHETIC_WEBSITE_PROVIDER}\n${task.slug}\n${task.group}\n${task.task_prompt}\n${task.site_url || ''}`)
    .digest('hex')
    .slice(0, 16);

  try {
    const artifact = await postJson<ArtifactJobResponse>(
      `${WEBSITE_SERVICE_URL}/api/v1/artifact-jobs`,
      prepared.source,
      `synthetic-artifact-${task.slug}-${suffix}`
    );
    const completed = artifact.operation.result?.websiteArtifactId
      ? artifact.operation
      : await pollOperation(artifact.operation.operationId);
    const websiteArtifactId = completed.result?.websiteArtifactId;
    if (!websiteArtifactId) throw new Error('Website service did not return an artifact id');

    const deployment = await postJson<DeploymentResponse>(
      `${WEBSITE_SERVICE_URL}/api/v1/deployments`,
      { websiteArtifactId },
      `synthetic-deployment-${task.slug}-${suffix}`
    );
    return appendStartPath(deployment.deployment.baseUrl, prepared.startPath);
  } finally {
    await prepared.cleanup?.();
  }
}
