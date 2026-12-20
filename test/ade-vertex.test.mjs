import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectVertexAuth, publicVertexStatus, buildVertexRuntimeEnv } from '../src/ade/vertex-auth.mjs';
import { models, defaultAiModelId } from '../src/ade/models.mjs';
import { setup } from '../test-support/ade.mjs';

function makeGcloudDir(t, { project = 'demo-vertex-proj', adc = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tc-gcloud-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'configurations'), { recursive: true });
  if (project) {
    writeFileSync(join(dir, 'configurations', 'config_default'), `[core]\naccount = user@example.com\nproject = ${project}\n`);
  }
  if (adc) {
    writeFileSync(join(dir, 'application_default_credentials.json'), '{"type":"authorized_user"}');
  }
  return dir;
}

test('detectVertexAuth handles offline, ADC, service account, api key, and hides secrets', t => {
  const gcloud = makeGcloudDir(t);
  assert.equal(detectVertexAuth({ CLOUDSDK_CONFIG: gcloud }, { offline: true }).available, false);

  const adc = detectVertexAuth({ CLOUDSDK_CONFIG: gcloud });
  assert.equal(adc.available, true);
  assert.equal(adc.method, 'adc');
  assert.equal(adc.project, 'demo-vertex-proj');
  assert.equal(adc.location, 'global');

  // ADC quota_project_id takes precedence over a stale gcloud config_default project.
  const quotaGcloud = makeGcloudDir(t, { project: 'stale-other-proj', adc: false });
  writeFileSync(join(quotaGcloud, 'application_default_credentials.json'),
    JSON.stringify({ type: 'authorized_user', quota_project_id: 'adc-owned-proj-123' }));
  const quotaAuth = detectVertexAuth({ CLOUDSDK_CONFIG: quotaGcloud });
  assert.equal(quotaAuth.available, true);
  assert.equal(quotaAuth.method, 'adc');
  assert.equal(quotaAuth.project, 'adc-owned-proj-123');
  assert.equal(detectVertexAuth({ CLOUDSDK_CONFIG: quotaGcloud, GOOGLE_CLOUD_PROJECT: 'explicit-proj-456' }).project, 'explicit-proj-456');

  const noProject = makeGcloudDir(t, { project: null, adc: true });
  const missingProj = detectVertexAuth({ CLOUDSDK_CONFIG: noProject });
  assert.equal(missingProj.available, false);
  assert.match(missingProj.reason, /GOOGLE_CLOUD_PROJECT/);

  const noAdc = makeGcloudDir(t, { project: 'demo-vertex-proj', adc: false });
  const missingAdc = detectVertexAuth({ CLOUDSDK_CONFIG: noAdc });
  assert.equal(missingAdc.available, false);
  assert.match(missingAdc.reason, /gcloud auth application-default login/);

  const apiKey = 'AIzaSyFakeTestKey12345';
  const viaKey = detectVertexAuth({ GOOGLE_CLOUD_API_KEY: apiKey, GOOGLE_CLOUD_LOCATION: 'us-central1' });
  assert.equal(viaKey.available, true);
  assert.equal(viaKey.method, 'api_key');
  assert.equal(viaKey.location, 'us-central1');
  const pub = publicVertexStatus(viaKey);
  assert.ok(!JSON.stringify(pub).includes(apiKey));

  const saFile = join(gcloud, 'sa.json');
  writeFileSync(saFile, '{}');
  const viaSa = detectVertexAuth({
    CLOUDSDK_CONFIG: noAdc,
    GOOGLE_APPLICATION_CREDENTIALS: saFile,
    GOOGLE_CLOUD_PROJECT: 'sa-project-123',
    OPENROUTER_API_KEY: 'sk-or-v1-should-never-leak'
  });
  assert.equal(viaSa.available, true);
  assert.equal(viaSa.method, 'service_account');
  const pubSa = publicVertexStatus(viaSa);
  assert.ok(!JSON.stringify(pubSa).includes(saFile));
  const runtimeEnv = buildVertexRuntimeEnv(viaSa, {
    GOOGLE_APPLICATION_CREDENTIALS: saFile,
    OPENROUTER_API_KEY: 'sk-or-v1-should-never-leak'
  });
  assert.equal(runtimeEnv.GOOGLE_CLOUD_PROJECT, 'sa-project-123');
  assert.equal(runtimeEnv.GOOGLE_APPLICATION_CREDENTIALS, saFile);
  assert.equal(runtimeEnv.OPENROUTER_API_KEY, undefined);

  assert.equal(defaultAiModelId({ openRouterAvailable: false, vertex: pub }), 'vertex-gemini-4-carbon');
  assert.equal(defaultAiModelId({ openRouterAvailable: true, vertex: pub }), 'auto');
  assert.equal(defaultAiModelId({ openRouterAvailable: false, vertex: { available: false } }), 'local');
  assert.ok(models.some(m => m.id === 'vertex-gemini-4-carbon' && m.provider === 'vertex'));
});

test('host exposes Vertex status without OpenRouter key, supports live vertexStatus refresh, and streams via google-vertex', async t => {
  const f = setup(t);
  const gcloud = makeGcloudDir(t, { project: 'demo-vertex-proj', adc: false });
  const env = { CLOUDSDK_CONFIG: gcloud };
  const requests = [];
  const { dispatch, send } = f.start({
    env,
    fetchModel: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body) });
      const sse = 'data: ' + JSON.stringify({
        responseId: 'resp-1',
        candidates: [{ content: { role: 'model', parts: [{ text: 'Vertex から応答しました' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 }
      }) + '\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
  });
  const init1 = await dispatch('init');
  assert.equal(init1.openRouterAvailable, false);
  assert.equal(init1.vertex.available, false);
  assert.equal(init1.providerAvailable, false);
  await assert.rejects(send('hello', { model: 'vertex-gemini-4-carbon' }), { code: 'NO_VERTEX_AUTH' });

  // Authenticate via API key without restarting ADE, then refresh live.
  env.GOOGLE_CLOUD_API_KEY = 'AIzaSyMockOnlyForTest';
  const refreshed = await dispatch('vertexStatus');
  assert.equal(refreshed.vertex.available, true);
  assert.equal(refreshed.providerAvailable, true);
  assert.ok(!JSON.stringify(refreshed).includes('AIzaSyMockOnlyForTest'));

  const reply = await send('こんにちは', { model: 'vertex-gemini-4-carbon' });
  assert.equal(reply.text, 'Vertex から応答しました');
  assert.equal(reply.model, 'Gemini 4 Carbon');
  assert.equal(reply.usage.requests, 1);
  assert.equal(reply.usage.input, 12);
  assert.equal(reply.usage.output, 5);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /gemini-4-carbon:streamGenerateContent/);
});

test('registerVertexProvider exposes all 12 latest Vertex AI chat models (including Neon & Helium) in ModelRuntime.getAvailable()', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { InMemoryCredentialStore, InMemoryModelsStore } = await import('@earendil-works/pi-ai');
  const { registerVertexProvider } = await import('../src/ade/pi.mjs');
  const { VERTEX_MODEL_IDS } = await import('../src/ade/models.mjs');
  const mr = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
    modelsPath: null, refreshOnCreate: false
  });
  registerVertexProvider(mr, () => {}, 8192, VERTEX_MODEL_IDS);
  const avail = (await mr.getAvailable()).map(m => `${m.provider}/${m.id}`);
  assert.ok(VERTEX_MODEL_IDS.includes('gemini-4-neon'));
  assert.ok(VERTEX_MODEL_IDS.includes('gemini-helium'));
  for (const id of VERTEX_MODEL_IDS) {
    assert.ok(avail.includes(`google-vertex/${id}`), `missing google-vertex/${id} in /model`);
  }
});
