import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AdeError, ensure } from './errors.mjs';
import { safePathEnv } from './text.mjs';

const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;
const ACCOUNT_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export function mapSkillKind(skillId) {
  switch (String(skillId || '').trim()) {
    case 'soccer-ownteam':
    case 'own-team-match-review':
      return 'ownteam';
    case 'soccer-opponent':
    case 'opponent-scouting-gameplan':
      return 'enemy';
    case 'soccer-player':
    case 'player-individual-analysis':
      return 'individual';
    case 'coach-training-review':
      return 'training';
    default:
      return null;
  }
}

export function validateBucketName(bucket) {
  const value = String(bucket || '').trim();
  if (!value) return '';
  ensure(BUCKET_RE.test(value) && !value.includes('..'), 'BAD_BUCKET', 'GCS バケット名の形式を確認してください。');
  return value;
}

export function validateGcloudAccount(account) {
  const value = String(account || '').trim();
  if (!value) return '';
  ensure(ACCOUNT_RE.test(value), 'BAD_ACCOUNT', 'gcloud アカウントの形式を確認してください。');
  return value;
}

function resolvePublisherRoot(root, env = process.env) {
  const candidates = [];
  if (typeof env.TACTIXCORE_PUBLISHER_ROOT === 'string' && env.TACTIXCORE_PUBLISHER_ROOT.trim()) {
    candidates.push(resolve(env.TACTIXCORE_PUBLISHER_ROOT.trim()));
  }
  if (typeof root === 'string' && root.trim()) {
    candidates.push(resolve(root));
  }
  for (const dir of candidates) {
    const packager = join(dir, 'apps/analysis_viewer/scripts/package_skill_report.py');
    const publisher = join(dir, 'apps/analysis_viewer/scripts/publish_skill_report.py');
    if (existsSync(packager) && existsSync(publisher)) {
      return { root: dir, packager, publisher };
    }
  }
  return null;
}

function runPython(script, args, { cwd, env, timeoutMs = 120_000 }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('python3', [script, ...args], {
      cwd,
      shell: false,
      env: {
        ...env,
        PATH: safePathEnv(env.PATH),
        PYTHONUNBUFFERED: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const outChunks = [];
    const errChunks = [];
    let outLen = 0;
    let errLen = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      rejectRun(new AdeError('GCS_TIMEOUT', 'GCS 処理がタイムアウトしました。接続と認証を確認してください。', 504));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', chunk => {
      outLen += chunk.length;
      if (outLen <= 256 * 1024) outChunks.push(chunk);
      else if (outChunks.length) outChunks.length = 0;
    });
    child.stderr.on('data', chunk => {
      errLen += chunk.length;
      if (errLen <= 64 * 1024) errChunks.push(chunk);
      else if (errChunks.length) errChunks.length = 0;
    });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectRun(error);
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      outChunks.length = 0;
      errChunks.length = 0;
      if (code !== 0) {
        const tail = stderr.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(-2).join(' / ')
          .replace(/ya29\.[A-Za-z0-9._-]+/g, '<TOKEN>')
          .replace(/\/Users\/[^/\s]+\//g, '~/')
          .slice(0, 260);
        rejectRun(new AdeError('GCS_SCRIPT_FAILED', tail ? `GCS 処理に失敗しました（${tail}）。` : 'GCS 処理に失敗しました。認証・バケット・入力を確認してください。', 500));
        return;
      }
      resolveRun({ stdout, stderr });
    });
  });
}

function summarizePlan(planDoc, planId, planPath) {
  const bytes = existsSync(planPath) ? readFileSync(planPath) : Buffer.alloc(0);
  const files = Array.isArray(planDoc?.uploads) ? planDoc.uploads
    : Array.isArray(planDoc?.files) ? planDoc.files : [];
  let totalBytes = 0;
  for (const item of files) {
    const size = Number(item?.size ?? item?.bytes ?? 0);
    if (Number.isFinite(size) && size > 0) totalBytes += size;
  }
  return {
    planId,
    env: 'dev',
    bucket: String(planDoc?.bucket || ''),
    version: String(planDoc?.version || planDoc?.report_version || ''),
    kind: String(planDoc?.kind || ''),
    prefix: String(planDoc?.prefix || planDoc?.remote_prefix || ''),
    fileCount: files.length || Number(planDoc?.file_count || 0),
    totalBytes,
    requiresNewTeam: Boolean(planDoc?.creates_team || planDoc?.new_team),
    requiresNewMatch: Boolean(planDoc?.creates_match || planDoc?.new_match),
    planDigest: createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  };
}

export function createGcsPublisher({ root, env = process.env, offline = false, demo = false }) {
  const pendingPlans = new Map();

  function status() {
    if (offline || demo) {
      return {
        available: false,
        env: 'dev',
        reason: offline ? 'オフラインモードでは GCS 連携は無効です。' : 'デモモードでは GCS 連携は無効です。',
        missing: ['online'],
        defaultBucket: ''
      };
    }
    const found = resolvePublisherRoot(root, env);
    const missing = [];
    if (!found) missing.push('publisher_scripts');
    const defaultBucket = validateBucketName(env.TACTIXCORE_GCS_DEV_BUCKET || '');
    return {
      available: missing.length === 0,
      env: 'dev',
      missing,
      defaultBucket,
      reason: missing.length
        ? 'この作業領域に package_skill_report.py / publish_skill_report.py が見つかりません（TACTIXCORE_PUBLISHER_ROOT で指定できます）。'
        : ''
    };
  }

  async function plan({ engineDir, reportMeta, input = {} }) {
    ensure(!offline && !demo, 'OFFLINE', 'オフライン／デモモードでは GCS 公開計画を作成できません。', 403);
    const found = resolvePublisherRoot(root, env);
    ensure(found, 'GCS_NOT_CONFIGURED', 'GCS 公開スクリプトが見つかりません。TACTIXCORE_PUBLISHER_ROOT を確認してください。', 400);

    const kind = mapSkillKind(input.kind || reportMeta?.skill_id);
    ensure(kind, 'UNSUPPORTED_KIND', 'この分析種別の GCS パッケージングは未対応です。');
    const teamId = String(input.teamId || reportMeta?.team_id || '').trim();
    const gameId = String(input.gameId || reportMeta?.match_id || reportMeta?.game_ids?.[0] || '').trim();
    ensure(SAFE_ID_RE.test(teamId), 'BAD_TEAM_ID', 'チーム ID を確認してください。');
    ensure(SAFE_ID_RE.test(gameId), 'BAD_GAME_ID', '試合 ID を確認してください。');

    const bucket = validateBucketName(input.bucket || env.TACTIXCORE_GCS_DEV_BUCKET || '');
    const account = validateGcloudAccount(input.account || env.TACTIXCORE_GCLOUD_ACCOUNT || '');
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : '';
    const allowNewTeam = input.allowNewTeam === true;
    const allowNewMatch = input.allowNewMatch === true;

    const stageId = randomUUID();
    const stageDir = join(root, 'temp', 'artifacts', 'ade-gcs-publish', stageId);
    mkdirSync(stageDir, { recursive: true, mode: 0o700 });
    const pkgDir = join(stageDir, 'pkg');
    const planPath = join(stageDir, 'publish_plan.json');

    const pkgArgs = [
      '--source', engineDir,
      '--out', pkgDir,
      '--kind', kind,
      '--game-id', gameId,
      ...(kind === 'individual' ? ['--player-id', teamId] : ['--team-id', teamId]),
      ...(title ? ['--title', title] : []),
      ...(allowNewTeam ? ['--allow-new-team'] : []),
      ...(allowNewMatch ? ['--allow-new-match'] : []),
      '--force'
    ];
    await runPython(found.packager, pkgArgs, { cwd: found.root, env });

    const planArgs = [
      'plan',
      '--env', 'dev',
      '--package', pkgDir,
      '--out', planPath,
      ...(bucket ? ['--bucket', bucket] : []),
      ...(account ? ['--gcloud-account', account] : []),
      ...(allowNewTeam ? ['--allow-new-team'] : []),
      ...(allowNewMatch ? ['--allow-new-match'] : [])
    ];
    await runPython(found.publisher, planArgs, { cwd: found.root, env });

    ensure(existsSync(planPath) && statSync(planPath).isFile(), 'GCS_PLAN_MISSING', '公開計画ファイルが生成されませんでした。', 500);
    const planDoc = JSON.parse(readFileSync(planPath, 'utf8'));
    const summary = summarizePlan(planDoc, stageId, planPath);
    if (pendingPlans.size >= 16) pendingPlans.delete(pendingPlans.keys().next().value);
    pendingPlans.set(stageId, { stageDir, planPath, account, createdAt: Date.now(), summary });
    return summary;
  }

  async function apply({ planId, confirm, account: accountInput }) {
    ensure(!offline && !demo, 'OFFLINE', 'オフライン／デモモードでは GCS に反映できません。', 403);
    ensure(confirm === true, 'CONFIRM_REQUIRED', 'GCS（dev）への反映確認が必要です。');
    const found = resolvePublisherRoot(root, env);
    ensure(found, 'GCS_NOT_CONFIGURED', 'GCS 公開スクリプトが見つかりません。', 400);
    const entry = pendingPlans.get(String(planId || ''));
    ensure(entry, 'GCS_PLAN_EXPIRED', '公開計画が見つかりません。先に計画を作成してください。', 404);
    const account = validateGcloudAccount(accountInput || entry.account || env.TACTIXCORE_GCLOUD_ACCOUNT || '');
    const receiptPath = join(entry.stageDir, 'publish_receipt.json');
    const applyArgs = [
      'apply',
      '--plan', entry.planPath,
      '--receipt', receiptPath,
      ...(account ? ['--gcloud-account', account] : [])
    ];
    await runPython(found.publisher, applyArgs, { cwd: found.root, env, timeoutMs: 240_000 });
    pendingPlans.delete(String(planId));
    let receipt = {};
    try { receipt = JSON.parse(readFileSync(receiptPath, 'utf8')); } catch { /* summary below */ }
    const receiptBytes = existsSync(receiptPath) ? readFileSync(receiptPath) : Buffer.alloc(0);
    return {
      ok: true,
      env: 'dev',
      bucket: String(receipt.bucket || entry.summary.bucket || ''),
      version: String(receipt.version || entry.summary.version || ''),
      uploadedCount: Number(receipt.uploaded_count ?? receipt.file_count ?? entry.summary.fileCount ?? 0),
      receiptDigest: createHash('sha256').update(receiptBytes).digest('hex').slice(0, 16)
    };
  }

  return { status, plan, apply };
}
