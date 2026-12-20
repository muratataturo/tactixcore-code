import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const LOCATION_RE = /^[a-z0-9-]+$/i;

function safeProject(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return PROJECT_RE.test(value) ? value : null;
}

function safeLocation(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return LOCATION_RE.test(value) ? value : null;
}

function gcloudConfigDir(env) {
  const custom = typeof env.CLOUDSDK_CONFIG === 'string' ? env.CLOUDSDK_CONFIG.trim() : '';
  return custom || join(homedir(), '.config', 'gcloud');
}

function readGcloudDefaultProject(configDir) {
  try {
    const file = join(configDir, 'configurations', 'config_default');
    if (!existsSync(file)) return null;
    const text = readFileSync(file, 'utf8');
    let inCore = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (line.startsWith('[') && line.endsWith(']')) {
        inCore = line.slice(1, -1).trim().toLowerCase() === 'core';
        continue;
      }
      if (!inCore) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      if (key === 'project') return safeProject(line.slice(eq + 1));
    }
  } catch { /* ignore unreadable config */ }
  return null;
}

function readAdcQuotaProject(adcPath) {
  try {
    if (!existsSync(adcPath)) return null;
    const parsed = JSON.parse(readFileSync(adcPath, 'utf8'));
    return safeProject(parsed?.quota_project_id);
  } catch { /* ignore unreadable ADC metadata */ }
  return null;
}

// Detect Google Vertex AI auth without reading secret values into browser payloads
// or spawning subprocesses on startup. Matches @earendil-works/pi-ai google-vertex auth.
export function detectVertexAuth(env = process.env, { offline = false, projectOverride, locationOverride } = {}) {
  const location = safeLocation(locationOverride) ?? safeLocation(env.GOOGLE_CLOUD_LOCATION) ?? 'global';
  if (offline) {
    return {
      available: false, method: null, project: null, location,
      reason: 'オフラインモードでは Vertex AI を利用できません。'
    };
  }
  const configDir = gcloudConfigDir(env);
  const adcPath = join(configDir, 'application_default_credentials.json');
  const hasAdc = existsSync(adcPath);
  const credPath = typeof env.GOOGLE_APPLICATION_CREDENTIALS === 'string'
    ? env.GOOGLE_APPLICATION_CREDENTIALS.trim() : '';
  const hasServiceAccount = Boolean(credPath && existsSync(credPath));
  // Prefer explicit overrides/env vars, then the ADC file's own quota_project_id
  // before gcloud config_default (which can point to a different org/project).
  const project = safeProject(projectOverride)
    ?? safeProject(env.GOOGLE_CLOUD_PROJECT)
    ?? safeProject(env.GCLOUD_PROJECT)
    ?? (hasAdc ? readAdcQuotaProject(adcPath) : null)
    ?? readGcloudDefaultProject(configDir);

  if (typeof env.GOOGLE_CLOUD_API_KEY === 'string' && env.GOOGLE_CLOUD_API_KEY.trim()) {
    return { available: true, method: 'api_key', project, location, reason: null };
  }

  if (hasServiceAccount && project) {
    return { available: true, method: 'service_account', project, location, reason: null };
  }

  if (hasAdc && project) {
    return { available: true, method: 'adc', project, location, reason: null };
  }

  const reason = !hasAdc && !hasServiceAccount
    ? 'Google Cloud の ADC 認証が見つかりません。端末で gcloud auth application-default login を実行してください。'
    : 'Google Cloud のプロジェクト ID が見つかりません。GOOGLE_CLOUD_PROJECT を設定するか gcloud config set project <ID> を実行してください。';
  return { available: false, method: null, project, location, reason };
}

// Browser-safe projection: never expose API keys, tokens, or local credential file paths.
export function publicVertexStatus(auth) {
  return {
    available: Boolean(auth?.available),
    method: auth?.method ?? null,
    project: auth?.project ?? null,
    location: auth?.location ?? 'global',
    reason: auth?.reason ?? null
  };
}

// Scoped environment passed to @earendil-works/pi-ai/api/google-vertex.
// Never copies OPENROUTER_API_KEY or unrelated secrets.
export function buildVertexRuntimeEnv(auth, env = process.env) {
  const out = {};
  if (auth?.project) out.GOOGLE_CLOUD_PROJECT = auth.project;
  if (auth?.location) out.GOOGLE_CLOUD_LOCATION = auth.location;
  if (auth?.method === 'service_account' && typeof env.GOOGLE_APPLICATION_CREDENTIALS === 'string'
    && env.GOOGLE_APPLICATION_CREDENTIALS.trim()) {
    out.GOOGLE_APPLICATION_CREDENTIALS = env.GOOGLE_APPLICATION_CREDENTIALS.trim();
  }
  return out;
}
