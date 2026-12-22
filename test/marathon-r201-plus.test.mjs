import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverCustomVideoSkills, VIDEO_SKILL_SCHEMA } from '../src/video-skills.mjs';
import { discoverCustomSportProfiles, SPORT_PROFILE_SCHEMA } from '../src/sport-profiles.mjs';
import { setup } from '../test-support/ade.mjs';

test('v0.127.0: discovery caches reuse unchanged results and invalidate immediately on change', t => {
  const f = setup(t);
  const sDir = join(f.root, '.agents', 'skills', 'tennis-review');
  mkdirSync(sDir, { recursive: true });
  const sFile = join(sDir, 'skill.json');
  writeFileSync(sFile, JSON.stringify({ schema: VIDEO_SKILL_SCHEMA, id: 'tennis-review', sport: 'tennis', label: 'テニス分析' }));
  const first = discoverCustomVideoSkills(f.root);
  const second = discoverCustomVideoSkills(f.root);
  assert.equal(first.length, 1);
  assert.equal(first, second); // cache hit

  writeFileSync(sFile, JSON.stringify({ schema: VIDEO_SKILL_SCHEMA, id: 'tennis-review', sport: 'tennis', label: 'テニス詳細分析V2' }));
  const third = discoverCustomVideoSkills(f.root);
  assert.notEqual(third, second);
  assert.equal(third[0].label, 'テニス詳細分析V2');

  const pDir = join(f.root, '.agents', 'sports', 'tennis');
  mkdirSync(pDir, { recursive: true });
  const pFile = join(pDir, 'sport.json');
  writeFileSync(pFile, JSON.stringify({ schema: SPORT_PROFILE_SCHEMA, id: 'tennis', label: 'テニス' }));
  const sp1 = discoverCustomSportProfiles(f.root);
  const sp2 = discoverCustomSportProfiles(f.root);
  assert.equal(sp1, sp2); // cache hit
  writeFileSync(pFile, JSON.stringify({ schema: SPORT_PROFILE_SCHEMA, id: 'tennis', label: 'テニス（ハード）' }));
  const sp3 = discoverCustomSportProfiles(f.root);
  assert.notEqual(sp3, sp2);
  assert.equal(sp3[0].label, 'テニス（ハード）');
});

test('v0.127.0: idle repaint guards, filter reset, ask double-submit guard, and duplicate /compact guard', () => {
  const app = readFileSync(new URL('../src/ade/ui/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /if \(sig === lastBgSig/);
  assert.match(app, /if \(sig === lastThreadsSig/);
  assert.match(app, /!document\.hidden/);
  assert.match(app, /フィルタを解除/);

  const render = readFileSync(new URL('../src/ade/ui/render.mjs', import.meta.url), 'utf8');
  assert.match(render, /if \(submitBtn\?\.disabled\) return;/);

  const host = readFileSync(new URL('../src/ade/host.mjs', import.meta.url), 'utf8');
  assert.match(host, /lastMsg\?\.kind === 'compact'/);
});
