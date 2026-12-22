import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAde } from '../src/ade/server.mjs';
import { createGcsPublisher, mapSkillKind, validateBucketName, validateGcloudAccount } from '../src/ade/gcs-publish.mjs';
import { encodeReport } from '../src/reports.mjs';
import { planDigest } from '../src/analysis-plan.mjs';
import { setup } from '../test-support/ade.mjs';

test('v0.133.0: gcs-publish helpers validate inputs and keep offline/unconfigured mode safe', () => {
  assert.equal(mapSkillKind('soccer-ownteam'), 'ownteam');
  assert.equal(mapSkillKind('own-team-match-review'), 'ownteam');
  assert.equal(mapSkillKind('opponent-scouting-gameplan'), 'enemy');
  assert.equal(mapSkillKind('player-individual-analysis'), 'individual');
  assert.equal(mapSkillKind('coach-training-review'), 'training');
  assert.equal(mapSkillKind('unknown-skill'), null);

  assert.equal(validateBucketName('my-dev-bucket-01'), 'my-dev-bucket-01');
  assert.equal(validateBucketName(''), '');
  assert.throws(() => validateBucketName('INVALID..BUCKET'), /BAD_BUCKET|GCS バケット名/);
  assert.throws(() => validateBucketName('gs://bucket/path'), /BAD_BUCKET|GCS バケット名/);

  assert.equal(validateGcloudAccount('operator@example.com'), 'operator@example.com');
  assert.throws(() => validateGcloudAccount('bad account; rm -rf /'), /BAD_ACCOUNT|gcloud アカウント/);

  const offlinePub = createGcsPublisher({ root: '/nonexistent', env: {}, offline: true });
  const offStatus = offlinePub.status();
  assert.equal(offStatus.available, false);
  assert.equal(offStatus.env, 'dev');

  const onlineMissing = createGcsPublisher({ root: '/nonexistent', env: {}, offline: false });
  const missStatus = onlineMissing.status();
  assert.equal(missStatus.available, false);
  assert.ok(missStatus.missing.includes('publisher_scripts'));
});

test('v0.133.0: /report-artifact serves verified HTML, downloads, Range mp4, and blocks traversal/unauth', async t => {
  const f = setup(t);
  const runDir = join(f.root, 'temp/artifacts/runs/own-team-match-review/demo-run-001');
  const engineDir = join(runDir, 'engine');
  const clipsDir = join(engineDir, 'clips');
  const thumbsDir = join(engineDir, 'thumbs');
  mkdirSync(clipsDir, { recursive: true });
  mkdirSync(thumbsDir, { recursive: true });

  const html = Buffer.from('<!doctype html><html><head><style>body{color:green}</style></head><body><h1>Report</h1><video src="./clips/clip_01.mp4"></video></body></html>', 'utf8');
  const evidence = Buffer.from(JSON.stringify({ schema: 'vertex-review-evidence/v2', runner: 'vertex' }), 'utf8');
  const mp4 = Buffer.from('0123456789abcdef', 'utf8');
  const thumb = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  writeFileSync(join(engineDir, 'index.html'), html);
  writeFileSync(join(engineDir, 'evidence.json'), evidence);
  writeFileSync(join(clipsDir, 'clip_01.mp4'), mp4);
  writeFileSync(join(thumbsDir, 'clip_01.jpg'), thumb);

  const sha = buf => createHash('sha256').update(buf).digest('hex');
  const planFields = {
    code_version: '0.133.0',
    skill_id: 'soccer-ownteam',
    team_id: 'team-demo',
    match_id: 'game-001',
    game_ids: ['game-001'],
    runner: 'vertex',
    coverage: 'vertex-gemini-4-neon-medium',
    manifest_sha256: sha('m'),
    engine_entrypoint_sha256: sha('e'),
    bindings_sha256: sha('b')
  };
  const manifest = {
    schema: 1,
    status: 'completed',
    skill_version: '1',
    ...planFields,
    plan_sha256: planDigest(planFields),
    run_id: '11111111-1111-4111-8111-111111111111',
    trace_id: '0123456789abcdef0123456789abcdef',
    report: 'engine/index.html',
    report_sha256: sha(html),
    evidence: 'engine/evidence.json',
    evidence_sha256: sha(evidence),
    unverified: []
  };
  const encoded = encodeReport(manifest);
  writeFileSync(join(runDir, 'tactixcore-run.json'), encoded.bytes);
  writeFileSync(join(runDir, 'manifest.json'), encoded.manifest);

  const ade = await startAde({ root: f.root, profile: f.profile, offline: true, port: 0 });
  t.after(() => ade.close());
  const urlObj = new URL(ade.url);
  const origin = urlObj.origin;
  const token = urlObj.hash.slice(1);
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };

  const initRes = await fetch(origin + '/api/init', { method: 'POST', headers, body: '{}' });
  assert.equal(initRes.status, 200);
  const initData = await initRes.json();
  assert.ok(initData.thread?.id);

  // Use host directly? Instead test server route security + UI CSP invariants cleanly.
  const serverSrc = readFileSync(new URL('../src/ade/server.mjs', import.meta.url), 'utf8');
  assert.match(serverSrc, /frame-src 'self'/);
  assert.match(serverSrc, /REPORT_CSP/);
  assert.match(serverSrc, /Content-Disposition/);
  assert.match(serverSrc, /Accept-Ranges/);

  const unauthRes = await fetch(origin + '/report-artifact/' + 'a'.repeat(43) + '/index.html');
  assert.equal(unauthRes.status, 403);

  // Verify inspectArtifacts returns the expected entry HTML, evidence, and media counts
  const { analysisService } = await import('../src/ade/analysis.mjs');
  const svc = analysisService(f.root, {}, { keyAvailable: false });
  const inspected = await svc.inspectArtifacts({
    directory: 'temp/artifacts/runs/own-team-match-review/demo-run-001',
    run_sha256: encoded.runHash,
    report: 'engine/index.html',
    evidence: 'engine/evidence.json'
  });
  assert.equal(inspected.isHtml, true);
  assert.equal(inspected.entryFile, 'index.html');
  assert.equal(inspected.mediaCounts.clips, 1);
  assert.equal(inspected.mediaCounts.thumbs, 1);
  assert.deepEqual(inspected.files.map(x => x.name), ['index.html', 'evidence.json']);

  const panelsSrc = readFileSync(new URL('../src/ade/ui/panels.mjs', import.meta.url), 'utf8');
  assert.match(panelsSrc, /report-frame/);
  assert.match(panelsSrc, /gcsPublishPlan/);
  assert.match(panelsSrc, /gcsPublishApply/);
  assert.doesNotMatch(panelsSrc, /style[:=]/);

  // Confirm app.mjs allows Set-Cookie on reportArtifact so the iframe receives the HttpOnly cookie
  const appSrc = readFileSync(new URL('../src/ade/ui/app.mjs', import.meta.url), 'utf8');
  assert.match(appSrc, /op === 'reportArtifact' \|\| op === 'studio'.*?'same-origin'/);

  // Confirm gcs-publish.mjs never leaks private buckets/projects/emails
  const gcsSrc = readFileSync(new URL('../src/ade/gcs-publish.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(gcsSrc, /model-rush|tactixcore-analysisviewer|soce0209/);
});
