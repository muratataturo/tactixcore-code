import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { planAnalysis } from '../src/analysis.mjs';
import { analysisService } from '../src/ade/analysis.mjs';

test('vertex runner requires --allow-vertex-media and project, and wires horizon options cleanly', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactixcore-vertex-test-')));
  try {
    const mp4 = join(dir, 'sample.mp4');
    writeFileSync(mp4, 'fake');
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      vertexProject: 'proj-test',
      env: {},
    }), /allow-vertex-media/);
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      env: { CLOUDSDK_CONFIG: join(dir, 'no-gcloud') },
    }), /vertex-project|GOOGLE_CLOUD_PROJECT/);
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      preprocessMode: 'invalid',
      env: {},
    }), /preprocess mode/i);
    const plan = planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-4-neon',
      thinkingLevel: 'low',
      preprocessMode: 'horizon',
      horizonCrop: '1920:460:0:250',
      auditConcurrency: 4,
      env: {},
    });
    assert.equal(plan.runner, 'vertex');
    assert.equal(plan.skill, 'soccer-ownteam');
    assert.equal(plan.coverage, 'vertex-gemini-4-neon-low');
    assert.ok(plan.args.includes('--preprocess-mode'));
    assert.ok(plan.args.includes('horizon'));
    assert.ok(plan.args.includes('--horizon-crop'));
    assert.ok(plan.args.includes('1920:460:0:250'));
    assert.ok(plan.args.includes('--audit-concurrency'));
    assert.ok(plan.args.includes('4'));
    assert.match(plan.manifestSha256, /^[0-9a-f]{64}$/);

    const hybridPlan = planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-helium',
      hybridVerifyModel: 'gemini-4-neon',
      hybridMergeRule: 'a',
      env: {},
    });
    assert.ok(hybridPlan.args.includes('--hybrid-verify-model'));
    assert.ok(hybridPlan.args.includes('gemini-4-neon'));
    assert.ok(hybridPlan.args.includes('--hybrid-merge-rule'));
    assert.ok(hybridPlan.args.includes('a'));
    assert.throws(() => planAnalysis('soccer-ownteam', {
      runner: 'vertex',
      playground: dir,
      team: 'fukuroi',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-helium',
      hybridVerifyModel: 'gemini-4-neon',
      hybridMergeRule: 'z',
      env: {},
    }), /hybrid merge rule/i);

    const playerPlan = planAnalysis('player-individual-analysis', {
      runner: 'vertex',
      playground: dir,
      team: 'trm45',
      player: 'blue45',
      playerName: '青45番',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-4-neon',
      thinkingLevel: 'low',
      env: {},
    });
    assert.equal(playerPlan.skill, 'soccer-player');
    assert.equal(playerPlan.player, 'blue45');
    assert.ok(playerPlan.args.includes('player'));
    assert.ok(playerPlan.args.includes('--player-name'));

    const coachPlan = planAnalysis('coach-training-review', {
      runner: 'vertex',
      playground: dir,
      team: 'ground-tr',
      video: mp4,
      allowVertexMedia: true,
      vertexProject: 'proj-test',
      model: 'gemini-4-neon',
      thinkingLevel: 'low',
      env: {},
    });
    assert.equal(coachPlan.skill, 'coach-training-review');
    assert.ok(coachPlan.args.includes('coach'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render_vertex_report falls back to bundled own-team template without .agents/skills and analysisService surfaces redacted stderr', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tactixcore-vertex-tpl-')));
  try {
    const pyScript = `
import sys
from pathlib import Path
sys.path.insert(0, 'runtime/vertex-review/scripts')
from render_vertex_report import render_own_team_html
root = Path(sys.argv[1])
data = {'clip_audits': [], 'home_summary_3pillars': {}, 'tactical_findings': [], 'attack_defense_linkages': [], 'position_evaluations': [], 'next_match_actions': [], 'limitations': []}
meta = {'mode': 'own', 'team_id': 't1', 'team_name': 'T1', 'player_name': None, 'own_kit': 'blue', 'opponent_name': 'Opp', 'opponent_kit': 'red', 'game_id': 'g1', 'model': 'gemini-4-neon', 'model_version': 'gemini-4-neon', 'thinking_level': 'low', 'wall_sec': 1}
h1 = render_own_team_html(data, [], meta, root, root / 'own')
assert len(h1) > 1000
assert 'REP3D_SCENES[0].id' not in h1.split('if (REP3D_SCENES.length)')[0]
assert 'REP3D_SCENES[0]?.id' in h1
from render_vertex_report import render_opponent_html
from render_player_and_coach import render_player_html, render_coach_html
opp_data = {'clip_audits': [], 'neutralize_weapons': [{'title': 'W1', 'counter_plan': 'P1'}], 'exploit_weaknesses': [], 'unit_matchups': [], 'key_players': [], 'set_pieces': [], 'training_menus': [], 'coaching_keywords': ['Press'], 'limitations': []}
meta['mode'] = 'opponent'
h2 = render_opponent_html(opp_data, [{'id': 'clip_01', 'mmss': '01:00', 'file': 'clips/clip_01.mp4', 'poster': 'thumbs/clip_01.jpg'}], meta, root, root / 'opp')
assert '対戦相手スカウティング' in h2 and 'W1' in h2 and 'sn-loading-ux-js' in h2
meta['mode'] = 'player'
h3 = render_player_html({'summary': 'ok', 'clip_audits': [], 'strengths': [], 'issues': [], 'training_actions': [], 'limitations': []}, [], meta, spatial_links=[])
assert len(h3) > 1000
meta['mode'] = 'coach'
h4 = render_coach_html({'summary': 'ok', 'clip_audits': [], 'strengths': [], 'issues': [], 'training_actions': [], 'limitations': []}, [], meta, spatial_links=[])
assert len(h4) > 1000
print('TPL_OK')
`;
    const out = execFileSync('python3', ['-c', pyScript, dir], { encoding: 'utf8' });
    assert.match(out, /TPL_OK/);

    const mp4 = join(dir, 'sample.mp4');
    writeFileSync(mp4, 'fake');
    const svc = analysisService(dir, { CLOUDSDK_CONFIG: join(dir, 'no-gcloud') }, {
      vertexProject: 'proj-test',
      start: async () => {
        throw new Error('FileNotFoundError: https://secret.invalid ya29.LEAKTOKEN /Users/alice/secret.html');
      }
    });
    const planned = svc.plan({
      skill: 'own-team-match-review', team: 't1', game: 'g1', videos: [mp4],
      runner: 'vertex', allowVertexMedia: true, model: 'gemini-4-neon', thinkingLevel: 'low'
    });
    await assert.rejects(svc.execute(planned, new AbortController().signal), error => {
      assert.equal(error.code, 'ANALYSIS_FAILED');
      assert(error.message.includes('FileNotFoundError'));
      assert(error.message.includes('<URL>'));
      assert(error.message.includes('<TOKEN>'));
      assert(!error.message.includes('ya29.LEAKTOKEN'));
      assert(!error.message.includes('/Users/alice/'));
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vertex_review select_clip_windows skips blank tail windows and honors max_clips and spec_windows', () => {
  const py = `
import ast, math
from pathlib import Path

src = Path('runtime/vertex-review/scripts/vertex_review.py').read_text(encoding='utf-8')
mod = ast.parse(src)
wanted = [n for n in mod.body if isinstance(n, ast.FunctionDef) and n.name == 'select_clip_windows']
ns = {'math': math, 'Any': object, '_is_blank_frame': lambda cap, sec: sec >= 500.0}
exec(compile(ast.Module(body=wanted, type_ignores=[]), 'vr', 'exec'), ns)
fn = ns['select_clip_windows']
# 700s video where >=500s is black: all 12 selected windows must lie before 500s
wins, skipped = fn(700.0, max_clips=12, span=16.0, spec_windows=None, cap=object())
assert len(wins) == 12, wins
assert skipped > 0, skipped
assert all(st + d * 0.5 < 500.0 for st, d in wins), wins
# Spec windows honor timestamps and skip blank ones
spec = [{'start_sec': 10, 'duration_sec': 12}, {'start_sec': 60, 'duration_sec': 12},
        {'start_sec': 120, 'duration_sec': 12}, {'start_sec': 200, 'duration_sec': 12},
        {'start_sec': 600, 'duration_sec': 12}]
swins, sskip = fn(700.0, max_clips=8, span=16.0, spec_windows=spec, cap=object())
assert len(swins) == 4 and sskip == 1, (swins, sskip)
assert all(st < 500.0 for st, _ in swins)
print('WIN_OK')
`;
  const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.match(out, /WIN_OK/);
});

test('generate_space_annotations retries truncated JSON with LOW thinking and skips unrecoverable clips', () => {
  const py = `
import ast, json, time
from pathlib import Path
from types import SimpleNamespace

src = Path('runtime/vertex-review/scripts/generate_space_annotations.py').read_text(encoding='utf-8')
mod = ast.parse(src)
wanted_assign = [n for n in mod.body if isinstance(n, ast.Assign) and any(getattr(t, 'id', '') in ('SPACE_MAX_OUTPUT_TOKENS', 'SPACE_ANNO_SCHEMA') for t in n.targets)]
wanted_fn = [n for n in mod.body if isinstance(n, ast.FunctionDef) and n.name == '_request_space_json']

calls = []
class FakeTypes:
    ThinkingLevel = SimpleNamespace(LOW='LOW', MEDIUM='MEDIUM', HIGH='HIGH')
    class Content:
        def __init__(self, role, parts): pass
    class Part:
        @staticmethod
        def from_text(text): return text
        @staticmethod
        def from_bytes(data, mime_type): return data
    class ThinkingConfig:
        def __init__(self, thinking_level): self.thinking_level = thinking_level
    class GenerateContentConfig:
        def __init__(self, **kw): self.__dict__.update(kw)

class FakeModels:
    def generate_content(self, model, contents, config):
        calls.append((config.thinking_config.thinking_level, config.max_output_tokens))
        if len(calls) == 1:
            return SimpleNamespace(
                text='{"best_frame_idx": 1, "note": "unterminated',
                candidates=[SimpleNamespace(finish_reason='FinishReason.MAX_TOKENS')],
                usage_metadata=None,
            )
        return SimpleNamespace(
            text=json.dumps({'best_frame_idx': 2, 'best_time_sec': 3.0, 'note': 'ok', 'spaces': []}),
            candidates=[SimpleNamespace(finish_reason='FinishReason.STOP')],
            usage_metadata=SimpleNamespace(prompt_token_count=10, candidates_token_count=20, thoughts_token_count=5, total_token_count=35),
        )

ns = {'Any': object, 'json': json, 'time': SimpleNamespace(perf_counter=lambda: 1.0, sleep=lambda _: None), 'types': FakeTypes}
exec(compile(ast.Module(body=wanted_assign + wanted_fn, type_ignores=[]), 'gsa', 'exec'), ns)
assert ns['SPACE_MAX_OUTPUT_TOKENS'] >= 16384
parsed, usage, _ = ns['_request_space_json'](SimpleNamespace(models=FakeModels()), 'gemini-4-neon', 'p', b'img', 'medium')
assert parsed['best_frame_idx'] == 2
assert usage['total_tokens'] == 35
assert calls == [('MEDIUM', 16384), ('LOW', 16384)], calls
assert 'skipped_clips' in src and 'as_completed' in src
print('GSA_RETRY_OK')
`;
  const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.match(out, /GSA_RETRY_OK/);
});
