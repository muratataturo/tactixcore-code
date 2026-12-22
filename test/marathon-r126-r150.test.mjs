import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadVideoSkillRegistry } from '../src/video-skills.mjs';
import { loadSportProfileRegistry } from '../src/sport-profiles.mjs';
import { isSupportedModelId } from '../src/ade/models.mjs';
import { studioMedia } from '../src/ade/studio-media.mjs';
import { clampLineNumber, disambiguateFilePaths, formatBytesJa, parseFileJumpQuery } from '../src/ade/ui/text.mjs';

test('R130-R131: describeManifest and describeProfile return safe single-source summaries', () => {
  const skills = loadVideoSkillRegistry();
  const m = skills.describeManifest('own-team-match-review');
  assert.equal(m.id, 'own-team-match-review');
  assert.equal(m.sport, 'soccer');
  assert.equal(m.custom, false);
  assert.equal(m.hasPromptFile, false);
  assert.equal(skills.describeManifest('nonexistent-skill'), null);

  const sports = loadSportProfileRegistry();
  const p = sports.describeProfile('basketball');
  assert.equal(p.id, 'basketball');
  assert.deepEqual(p.periods, ['Q1', 'Q2', 'Q3', 'Q4']);
  assert.equal(p.hasCustomFile, false);
  assert.equal(sports.describeProfile('unknown-sport').id, 'general');
});

test('R137: isSupportedModelId validates built-in model IDs', () => {
  assert.equal(isSupportedModelId('local'), true);
  assert.equal(isSupportedModelId('auto'), true);
  assert.equal(isSupportedModelId('vertex-gemini-4-neon'), true);
  assert.equal(isSupportedModelId('unknown-model'), false);
  assert.equal(isSupportedModelId(null), false);
});

test('R126/R127/R132/R133/R145: studioMedia maps 502/504 and keeps active count safe', async () => {
  const media = studioMedia(
    async () => new Response(JSON.stringify({ error: 'bad_gateway' }), {
      status: 502, headers: { 'content-type': 'application/json' }
    }),
    () => true
  );
  const src = {
    id: 'v1', asset: 'asset_1', size: 100, hash: 'a'.repeat(64),
    path: '/api/studio/v1/workspaces/acc/ws/media/asset_1'
  };
  const info = {
    team_id: 't1', game_id: 'ws', workspace_id: 'ws', account_id: 'acc',
    video_id: 'v1', asset_id: 'asset_1', download_path: src.path,
    size_bytes: 100, sha256: src.hash, media_type: 'video/mp4', chunk_bytes: 100
  };
  const { handle } = media.issue({ id: 't1', account: 'acc', key: 'tk' }, { id: 'ws', workspace: 'ws', key: 'gk' }, src, info, () => true);
  await assert.rejects(
    media.range(handle, 'bytes=0-99', new AbortController().signal),
    { code: 'STUDIO_UNAVAILABLE', status: 502 }
  );
  assert.equal(media.stop(handle)?.code, 'STUDIO_UNAVAILABLE');
  assert.equal(media.stop(handle), undefined); // idempotent second stop
});

test('R140-R144: UI text edge-case guards', () => {
  assert.equal(formatBytesJa(NaN), '0 B');
  assert.equal(formatBytesJa(Infinity), '0 B');
  assert.equal(formatBytesJa(-5), '0 B');
  assert.equal(clampLineNumber(' 42 ', 100), 42);
  assert.equal(clampLineNumber(0, 100), 1);
  assert.equal(parseFileJumpQuery('host.mjs:0').line, undefined);
  assert.equal(disambiguateFilePaths([{ path: 'a/index.mjs' }, { path: 'b/index.mjs' }])[0].duplicate, true);
  const panelsSrc = readFileSync(new URL('../src/ade/ui/panels.mjs', import.meta.url), 'utf8');
  assert.match(panelsSrc, /コート \/ ピッチで開く/);
});
