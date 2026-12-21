import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BUILTIN_SPORT_PROFILES,
  SPORT_PROFILE_SCHEMA,
  isValidSportId,
  loadSportProfileRegistry
} from '../src/sport-profiles.mjs';
import { example, matchData, matchReport } from '../src/ade/match.mjs';
import { planAnalysis } from '../src/analysis.mjs';
import { setup } from '../test-support/ade.mjs';

function writeCustomSport(root, id, manifest) {
  const dir = join(root, '.agents', 'sports', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'sport.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  return dir;
}

test('built-in sport profiles expose 5 sports and preserve soccer defaults', () => {
  const reg = loadSportProfileRegistry();
  assert.deepEqual(reg.profiles.map(p => p.id), BUILTIN_SPORT_PROFILES.map(p => p.id));
  assert.deepEqual(reg.profiles.map(p => p.id), ['soccer', 'basketball', 'futsal', 'volleyball', 'general']);
  assert.equal(isValidSportId('handball'), true);
  assert.equal(isValidSportId('../bad'), false);
  assert.equal(isValidSportId('Bad_Sport'), false);
  assert.equal(reg.resolve('soccer').bg, '#17493e');
  assert.equal(reg.resolve('basketball').periods.length, 4);
  assert.equal(reg.resolve('volleyball').periods.length, 3);
  assert.equal(reg.resolve('unknown').id, 'soccer');
  assert.equal(reg.resolveOrGeneral('unknown').id, 'general');
  const parsedExample = matchData(example);
  assert.equal(parsedExample.sport, undefined);
  assert.equal(parsedExample.shots.length, example.shots.length);
});

test('dynamic sport profile discovery loads valid custom sport.json and rejects unsafe manifests/markings', t => {
  const f = setup(t);
  writeCustomSport(f.root, 'handball', {
    schema: SPORT_PROFILE_SCHEMA,
    id: 'handball',
    label: 'ハンドボール',
    surfaceLabel: 'コート',
    title: 'シュートマップ',
    eventLabel: 'シュート',
    metricLabel: 'xG',
    bg: '#1c4d6e',
    lineColor: '#ffffff',
    width: 708,
    height: 372,
    meters: { width: 40, height: 20 },
    coordMax: { x: 40, y: 20 },
    periods: ['前半', '後半'],
    periodSplitMinute: 30,
    outcomes: [
      { id: 'goal', label: '得点', tone: 'gold', isScore: true, isTarget: true },
      { id: 'save', label: 'セーブ', tone: 'mint', isScore: false, isTarget: true },
      { id: 'miss', label: 'ミス', tone: 'neutral', isScore: false, isTarget: false }
    ],
    markings: [
      { type: 'rect', x: 24, y: 16, width: 660, height: 340 },
      { type: 'line', x1: 354, y1: 16, x2: 354, y2: 356 },
      { type: 'path', d: 'M24 60 A90 90 0 0 1 114 150', stroke: 'url(#evil)', fill: 'none' },
      { type: 'path', d: 'M0 0"><script>alert(1)</script>' }
    ]
  });

  // Invalid: built-in override attempt
  writeCustomSport(f.root, 'soccer', { schema: SPORT_PROFILE_SCHEMA, id: 'soccer', label: 'Evil Soccer' });
  // Invalid: directory mismatch
  writeCustomSport(f.root, 'bad-dir', { schema: SPORT_PROFILE_SCHEMA, id: 'other-id', label: 'Mismatch' });
  // Invalid: oversized (>16 KiB)
  writeCustomSport(f.root, 'big-sport', JSON.stringify({
    schema: SPORT_PROFILE_SCHEMA, id: 'big-sport', label: 'Too Big', pad: 'x'.repeat(17 * 1024)
  }));
  // Invalid: symlinked directory
  const outside = join(f.profile, 'outside-sport');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'sport.json'), JSON.stringify({
    schema: SPORT_PROFILE_SCHEMA, id: 'sym-sport', label: 'Symlink Sport'
  }));
  symlinkSync(outside, join(f.root, '.agents', 'sports', 'sym-sport'));

  const reg = loadSportProfileRegistry({ playgroundRoot: f.root });
  assert.deepEqual(reg.profiles.map(p => p.id), ['soccer', 'basketball', 'futsal', 'volleyball', 'general', 'handball']);
  assert.equal(reg.byId.get('soccer').label, 'サッカー');

  const hb = reg.byId.get('handball');
  assert.equal(hb.label, 'ハンドボール');
  assert.equal(hb.coordMax.x, 40);
  // Evil path marking dropped; evil stroke sanitized away; valid markings kept
  assert.equal(hb.markings.length, 3);
  assert.equal(hb.markings[2].stroke, undefined);
  assert(hb.profileFile?.endsWith('handball/sport.json'));

  const pubHb = reg.publicProfiles.find(p => p.id === 'handball');
  assert.equal('profileFile' in pubHb, false);
  assert.doesNotMatch(JSON.stringify(pubHb), /\/Users|\/var|\/tmp|sport\.json/);

  // Multi-sport matchData + matchReport support
  const hbMatch = matchData({
    schema: 'tactixcore-shots/v1',
    sport: 'handball',
    team: 'Red HB',
    opponent: 'Blue HB',
    shots: [
      { minute: 5, player: 'A', x: 34, y: 10, xg: 0.42, result: 'goal' },
      { minute: 41, player: 'B', x: 32, y: 8, xg: 0.25, result: 'save' }
    ]
  }, { registry: reg });
  assert.equal(hbMatch.sport, 'handball');
  assert.equal(hbMatch.shots[0].half, 1);
  assert.equal(hbMatch.shots[1].half, 2);
  const report = matchReport(hbMatch, 0, undefined, { registry: reg });
  assert.match(report, /得点/);
  assert.match(report, /0\.67/);

  // Basketball 4-quarter matchData + matchReport
  const bbMatch = matchData({
    schema: 'tactixcore-shots/v1',
    sport: 'basketball',
    team: 'Green Five',
    opponent: 'Gold Five',
    shots: [
      { minute: 4, period: 1, player: 'P1', x: 88, y: 50, xg: 1.2, result: 'made' },
      { minute: 15, period: 2, player: 'P2', x: 75, y: 20, xg: 1.0, result: 'missed' },
      { minute: 26, period: 3, player: 'P1', x: 92, y: 48, xg: 1.5, result: 'made' },
      { minute: 38, period: 4, player: 'P3', x: 80, y: 78, xg: 1.1, result: 'foul' }
    ]
  });
  assert.equal(bbMatch.shots.length, 4);
  const bbReport = matchReport(bbMatch);
  assert.match(bbReport, /Q1/);
  assert.match(bbReport, /Q4/);
  assert.match(bbReport, /xPTS/);

  // planAnalysis passes --sport-profile-file and hashes it into manifestSha256
  const skillDir = join(f.root, '.agents', 'skills', 'handball-review');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'skill.json'), JSON.stringify({
    schema: 'tactixcore-video-skill/v1',
    id: 'handball-review',
    sport: 'handball',
    mode: 'custom',
    label: 'ハンドボール分析'
  }));
  const video = join(f.root, 'hb.mp4');
  writeFileSync(video, 'fake-mp4');
  const p1 = planAnalysis('handball-review', {
    playground: f.root, env: f.env, team: 'hb-a', video,
    runner: 'vertex', allowVertexMedia: true, vertexProject: 'demo-proj'
  });
  assert.equal(p1.args[p1.args.indexOf('--sport-profile-file') + 1], hb.profileFile);
  writeFileSync(hb.profileFile, JSON.stringify({
    schema: SPORT_PROFILE_SCHEMA, id: 'handball', label: 'ハンドボール改'
  }));
  const p2 = planAnalysis('handball-review', {
    playground: f.root, env: f.env, team: 'hb-a', video,
    runner: 'vertex', allowVertexMedia: true, vertexProject: 'demo-proj'
  });
  assert.notEqual(p1.manifestSha256, p2.manifestSha256);
});

test('host init exposes sportProfiles without filesystem paths', async t => {
  const f = setup(t);
  writeCustomSport(f.root, 'lacrosse', {
    schema: SPORT_PROFILE_SCHEMA,
    id: 'lacrosse',
    label: 'ラクロス',
    periods: ['Q1', 'Q2', 'Q3', 'Q4'],
    bg: '#1c4f3f'
  });
  const c = f.start();
  const init = await c.dispatch('init');
  assert(Array.isArray(init.sportProfiles));
  assert(init.sportProfiles.some(p => p.id === 'lacrosse' && p.label === 'ラクロス'));
  assert(init.sportProfiles.some(p => p.id === 'basketball'));
  assert.doesNotMatch(JSON.stringify(init.sportProfiles), /profileFile|sport\.json/);
});

test('render_generic_html renders built-in basketball and custom handball SVG courts with escaped coordinates', () => {
  const py = [
    'import sys',
    'sys.path.insert(0, "runtime/vertex-review/scripts")',
    'from render_vertex_report import render_generic_html',
    'data = {',
    '  "title": "コート図テスト",',
    '  "summary": "座標プロット確認",',
    '  "court_events": [{"label": "PnR <x>", "x": 85, "y": 42}, {"label": "out", "x": 999, "y": 10}]',
    '}',
    'meta = {"skill_id": "basketball-game-review", "sport": "basketball", "team_name": "Demo"}',
    'html_bb = render_generic_html(data, [], meta)',
    'custom_prof = {"label": "ハンドボール", "bg": "#1c4d6e", "lineColor": "url(#bad)", "meters": {"width": 40, "height": 20}, "coordMax": {"x": 40, "y": 20}, "periods": ["前半", "後半"], "markings": [{"type": "rect", "x": 24, "y": 16, "width": 660, "height": 340}, {"type": "path", "d": "M0 0<script>"}]}',
    'html_hb = render_generic_html({"title": "HB", "court_events": [{"label": "6m", "x": 35, "y": 10}]}, [], {"skill_id": "hb-review", "sport": "handball"}, sport_profile=custom_prof)',
    'print("BB_LEN", len(html_bb))',
    'assert "court-svg" in html_bb',
    'assert "#5c3b21" in html_bb',
    'assert "PnR &lt;x&gt; (85, 42)" in html_bb',
    'assert "プロット: 1件" in html_bb',
    'assert "#1c4d6e" in html_hb',
    'assert "url(#bad)" not in html_hb',
    'assert "<script>" not in html_hb',
    'assert "プロット: 1件" in html_hb',
    'print("PY_COURT_OK")'
  ].join('\n');
  const res = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /PY_COURT_OK/);
});
