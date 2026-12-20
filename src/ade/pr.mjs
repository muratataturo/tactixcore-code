import { execFileSync } from 'node:child_process';
import { safeGitEnv } from './text.mjs';

// Pure check-rollup evaluator informed by T3 Code #60001 and #59730:
// - Explicit `STALE` conclusion is treated as `pending` (NOT neutral/passing),
//   while keeping its completed timestamp so a newer successful retry supersedes it.
// - Unavailable `labels` stays `null` rather than masquerading as an empty array `[]`.

function toCheckStatus(raw) {
  const conclusion = (raw?.conclusion || '').trim().toUpperCase();
  const status = (raw?.status || '').trim().toUpperCase();
  switch (conclusion) {
    case 'SUCCESS': return 'success';
    case 'FAILURE':
    case 'TIMED_OUT':
    case 'ACTION_REQUIRED':
    case 'STARTUP_FAILURE': return 'failure';
    case 'CANCELLED': return 'cancelled';
    case 'SKIPPED': return 'skipped';
    case 'STALE':
    case 'PENDING':
    case 'EXPECTED': return 'pending';
    case 'NEUTRAL': return 'neutral';
    default:
      if (status && status !== 'COMPLETED') return 'pending';
      return 'neutral';
  }
}

function parseTimestamp(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

export function evaluatePrChecks(rawChecks) {
  if (!Array.isArray(rawChecks) || rawChecks.length === 0) {
    return { state: 'none', checks: [], pending: 0, failed: 0, passed: 0 };
  }
  const latestByName = new Map();
  for (const raw of rawChecks) {
    const name = String(raw?.name || raw?.context || 'check').trim();
    const status = toCheckStatus(raw);
    const isActivelyRunning = status === 'pending' && (raw?.status || '').trim().toUpperCase() !== 'COMPLETED';
    // A STALE run is pending for the gate, but finished for ordering against a retry (t3code #60001).
    const orderAt = isActivelyRunning ? Number.MAX_SAFE_INTEGER : (parseTimestamp(raw?.completedAt) || parseTimestamp(raw?.startedAt));
    const prev = latestByName.get(name);
    if (!prev || orderAt >= prev.orderAt) {
      latestByName.set(name, { name, status, required: raw?.isRequired === true, orderAt });
    }
  }
  const checks = [];
  let failed = 0, pending = 0, passed = 0;
  for (const { name, status, required } of latestByName.values()) {
    checks.push({ name, status, required });
    if (status === 'failure' || status === 'cancelled') failed++;
    else if (status === 'pending') pending++;
    else if (status === 'success') passed++;
  }
  const state = failed > 0 ? 'failing' : pending > 0 ? 'pending' : passed > 0 ? 'passing' : 'neutral';
  return { state, checks, pending, failed, passed };
}

export function normalizePrDetail(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rollup = evaluatePrChecks(raw.statusCheckRollup);
  // Keep unavailable labels distinct from an explicit empty set (t3code #59730).
  let labels = null;
  if (Array.isArray(raw.labels)) {
    labels = [];
    for (let i = 0; i < raw.labels.length; i++) {
      const l = raw.labels[i];
      const name = typeof l === 'string' ? l : l?.name;
      if (name) labels.push(name);
    }
  }
  return {
    number: Number.isSafeInteger(raw.number) ? raw.number : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    state: typeof raw.state === 'string' ? raw.state.toUpperCase() : 'UNKNOWN',
    url: typeof raw.url === 'string' && /^https:\/\/github\.com\//.test(raw.url) ? raw.url : null,
    mergeStateStatus: typeof raw.mergeStateStatus === 'string' ? raw.mergeStateStatus.toUpperCase() : null,
    queued: raw.mergeStateStatus?.toUpperCase() === 'BLOCKED' ? false : Boolean(raw.autoMergeRequest),
    labels,
    checks: rollup
  };
}

export function fetchBranchPrStatus(root, { offline = false, demo = false, env = process.env } = {}) {
  if (offline || demo) return { available: false, pr: null };
  try {
    const out = execFileSync('gh', [
      'pr', 'view', '--json', 'number,title,state,url,mergeStateStatus,statusCheckRollup,labels,autoMergeRequest'
    ], {
      cwd: root, shell: false, timeout: 5000, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        PATH: env.PATH,
        HOME: env.HOME,
        GH_TOKEN: env.GH_TOKEN,
        GITHUB_TOKEN: env.GITHUB_TOKEN,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_NO_LAZY_FETCH: '1',
        ...safeGitEnv
      }
    }).toString('utf8');
    return { available: true, pr: normalizePrDetail(JSON.parse(out)) };
  } catch {
    return { available: true, pr: null };
  }
}
