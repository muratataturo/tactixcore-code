import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { setup } from '../test-support/ade.mjs';
import { archive, openReview } from '../test-support/vertex.mjs';
import { analysisService } from '../src/ade/analysis.mjs';
import { planAnalysis } from '../src/analysis.mjs';
import { runAnalysisCommand } from '../src/analysis-cli.mjs';
import { verifyReport } from '../src/reports.mjs';

function checkPython(body) {
  execFileSync('python3', ['-c', "import sys\nsys.path.insert(0,'runtime/vertex-review/scripts')\n" + body]);
}

test('Vertex: merge overlapping intervals only within the same match and source video', () => {
  checkPython(String.raw`
from review_evidence import measured_seconds, prepare_review
a=dict(id='a', start_sec=12, duration_sec=8, coach_source={'match':'M1'})
b=dict(a, id='b', start_sec=15)
c=dict(a, id='c', coach_source={'match':'M2'})
d=dict(a, id='d', video_index=2)
assert measured_seconds([a,b])==11
assert measured_seconds([c,a,b])==19
assert measured_seconds([d,a,b,c])==27
assert measured_seconds([dict(a,coach_source=None),dict(b,coach_source={})])==11
assert measured_seconds([a,dict(c,duration_sec=0)]) is None
audits=[dict(clip_id=x['id'], observation='Move', polarity='good') for x in (a,b,c)]
_,quality=prepare_review({'clip_audits':audits},[a,b,c],'coach')
assert quality['reviewed_seconds']==19
`);
});

test('Vertex: cited observations only, no guessed positions, sample score or duplicate coverage', () => {
  checkPython(String.raw`
import json
from review_evidence import prepare_review, shot_status, context_of
from team_report import shot_point, render_team_html
clips = [{"id":f"c{i}", "start_sec":i*8, "duration_sec":12} for i in range(1, 6)]
obs = {"is_shot":True, "shot_team":"own", "shot_outcome":"goal","is_goal":True,
       "shot_confidence":"high", "observation":"試合中のPK", "timestamp_mmss":"99:59"}
a = dict(obs, clip_id="c1")
b = dict(obs, clip_id="c2", observation="PK戦で1人目が決めた")
c = dict(obs, clip_id="c3", observation="PK戦の準備", event_type="PK戦準備")
d = dict(obs, clip_id="c4", shot_confidence="low")
assert context_of(a)=="match" and context_of(b)=="shootout" and context_of(c)=="non_play"
assert context_of(dict(b, play_context="match"))=="match"
assert shot_status(dict(a,is_goal=False))!="counted"
assert shot_status(dict(a,shot_outcome_detail="gk_1v1_stop"))!="counted"
assert shot_status(dict(a,restart_after="throw_in"))!="counted"
assert shot_point(a) is None and shot_point(dict(a,shot_x_pct=89,shot_y_pct=50)) is None
position=dict(a,shot_x_pct=89,shot_y_pct=50,shot_coordinate_frame="attacking_right")
assert shot_point(position)[:2]==(93.45,34.0)
assert shot_point(dict(position,shot_x_pct=-1)) is None
data = {"clip_audits":[a,b,c,d,dict(a,clip_id="nope"),dict(a,clip_id="c5"),dict(b,clip_id="c5")],
        "position_evaluations":[{"position":name,"strength":"守備","evidence_clip_ids":["c1"]} for name in ["ゴールキーパー","中盤","サイドバック","中盤"]],
        "tactical_findings":[{"title":"未照合","category":"issue","clip_ids":["c5","x"]},
                            {"title":"好機","category":"strength","clip_ids":["c2","c2","c3"]}],
        "next_match_actions":[{"priority":2,"title":"後から実施","evidence_clip_ids":["c4"]},
                              {"priority":1,"title":"先に実施","evidence_clip_ids":["c2"]}]}
raw = json.dumps(data)
view, q = prepare_review(data, clips, "own")
assert raw == json.dumps(data)
assert q["match_shots"]==q["shootout_kicks"]==1 and q["held_candidates"]==2, q
assert q["duplicate_audits"]==q["missing_audits"]==q["unknown_audits"]==q["unlinked_items"]==1
assert q["reviewed_seconds"]==36
assert q["invalid_references"]==2 and q["repeated_references"]==1 and q["supplemental_references"]==1
assert view["tactical_findings"][0]["clip_ids"]==[]
assert view["tactical_findings"][1]["clip_ids"]==["c2"]
assert view["tactical_findings"][1]["context_clip_ids"]==["c3"]
assert view["clip_audits"][0]["timestamp_mmss"]=="00:08"
doc=render_team_html(data,clips,{},"own",[],"","")
assert doc.count('<section role="tabpanel"')==9
assert doc.index("先に実施") < doc.index("後から実施") and "PK戦のキック（別集計）" in doc
assert 'data-category="issue"' in doc and 'data-clip-id="x"' not in doc
assert "<h3>ゴールキーパー</h3>" in doc and doc.count("<h3>中盤</h3>")==4
assert "11ポジション" not in doc and "ロールモデル候補" not in doc and "1 - 0" not in doc
assert 'data-clip-id="c2"' in doc.split('class="hero"')[1].split("</section>")[0]
assert "99:59" not in doc and "tactical_lab/index.html" not in doc
`);
});

test('Vertex: prompts preserve evidence from the visual audit and reject fabricated or repeated windows', () => {
  checkPython(String.raw`
import vertex_review as vr
from review_evidence import clip_index
for schema in [vr.OWN_TEAM_SCHEMA, vr.OPPONENT_SCHEMA]:
 assert "play_context" in schema["properties"]["clip_audits"]["items"]["required"]
 assert "clip_ids" in next(v for k,v in schema["properties"].items() if "pillars" in k)["items"]["required"]
assert "shootout" in vr.build_horizon_prompt("a","blue","b","red",True)
assert "件数を埋めず" in vr.team_instructions("own")
for mode in ["own", "opponent"]:
 fields=vr.synthesis_schema(mode)["properties"]["clip_audits"]["items"]["properties"]
 assert "interpretation" in fields and "practice" in fields
 assert "observation" not in fields and "shot_x_pct" not in fields
assert "shot_sec_in_clip" not in vr.HORIZON_AUDIT_SCHEMA["required"]
base = {"clip_id":"c1","is_goal":False,"observation":"直接観察","shot_x_pct":82,"shot_y_pct":62}
merged=vr.merge_audited_clips([base],[dict(base,is_goal=True,observation="変更",shot_x_pct=11,interpretation="判断")])
assert merged==[dict(base,interpretation="判断")]
assert vr.merge_audited_clips([base],[dict(base,practice="候補1"),dict(base,practice="候補2")])==[base]
assert len(vr.select_clip_windows(9.0)[0])==1
windows=[dict(start_sec=n,duration_sec=9) for n in (50,30,10,70,98)]
assert vr.select_clip_windows(105, spec_windows=windows)[0]==[(10,9),(30,9),(50,9),(70,9),(98,7)]
assert vr.select_clip_windows(105, spec_windows=[{"start_sec":103,"duration_sec":12}])[0]==[(103,2)]
assert vr.select_clip_windows(105, spec_windows=[])[0]==[]
assert vr.select_clip_windows(105, spec_windows=[{"start_sec":999}])[0]==[]
vr._is_blank_frame = lambda cap, sec: True
assert vr.select_clip_windows(70,cap=object())[0]==[]
for clips in [[{"id":"../clip"}],[{"id":"x"},{"id":"x"}]]:
 try: clip_index(clips)
 except ValueError: pass
 else: raise AssertionError("Unsafe or duplicate clip passed")
`);
});

test('Vertex CLI replays the exact saved own and opponent clips without the original video or Google SDK', async t => {
  const f = setup(t);
  for (const mode of ['own', 'opponent']) {
    const dir = join(f.root, mode);
    const raw = archive(dir, mode);
    const args = [mode === 'own' ? 'own-team-match-review' : 'opponent-scouting-gameplan',
      '--runner', 'vertex', '--team-id', 'club', '--game', 'match', '--team-name', 'FC <Test>',
      '--rerender-from', join(dir, 'report_data.json'), '--playground', f.root,
      ...(mode === 'opponent' ? ['--opponent', 'visitors'] : [])];
    let result, error;
    const options = { env: { PATH: process.env.PATH, HOME: f.base },
      out: text => { result = JSON.parse(text); }, err: text => { error = text; } };
    assert.equal(await runAnalysisCommand('run', [...args, '--dry-run'], options), 0, error);
    const expected = result.plan_sha256;
    assert.equal(await runAnalysisCommand('run', [...args, '--expected-plan-sha256', expected], options), 0, error);
    const verified = await verifyReport(result.directory, result.run_sha256);
    assert.equal(verified.status, 'verified');
    const doc = readFileSync(join(result.directory, result.report), 'utf8');
    const proof = JSON.parse(readFileSync(join(result.directory, result.evidence)));
    assert.equal(proof.rerender, true);
    assert.equal(proof.report_quality.reviewed_count, 2);
    assert.equal(proof.seeded_annos_count, 1);
    assert.match(proof.vertex_audit_sha256, /^[0-9a-f]{64}$/);
    assert.equal(proof.display_assets['thumbs/c2.jpg'].length, 64);
    assert.equal(proof.tactical_3d_meta.viewer_html, 'blender_3d/reconstruction/viewer/index.html');
    assert.doesNotMatch(doc, /<\/script><b>test/);
    assert.match(doc, /FC &lt;Test&gt;/);
    assert.match(doc, /tactical_lab\/full\.html/);
    if (mode === 'opponent') assert.match(doc, /縦を切る/);
    assert.equal(readFileSync(join(dir, 'report_data.json'), 'utf8'), raw);
    assert.equal(readFileSync(join(result.directory, 'engine/clips/c2.mp4'), 'utf8'), 'c2');
    const record = { ...result, ...verified };
    const svc = analysisService(f.root, options.env, { offline: true });
    assert.equal((await svc.inspectArtifacts(record)).canRerender, true);
    const replayed = await svc.rerender(record, new AbortController().signal);
    assert.equal(replayed.status, 'verified');
    assert.notEqual(replayed.run_id, result.run_id);
    writeFileSync(join(result.directory, 'engine/initial_annotations.json'), '[]');
    await assert.rejects(svc.rerender(record, new AbortController().signal), { code: 'UNVERIFIED' });
    writeFileSync(join(dir, 'clips/c1.mp4'), 'changed');
    assert.equal(await runAnalysisCommand('run', args, options), 1);
    writeFileSync(join(dir, 'report_data.json'), '{}');
    assert.equal(await runAnalysisCommand('run', [...args, '--expected-plan-sha256', expected], options), 1);
    assert.match(error, /does not match/);
  }
});

test('ADE offers a separate confirmed local replay, keeping the original successful plan locked', async t => {
  const f = setup(t);
  const video = f.write('input.mp4', 'media');
  let requests = 0;
  const client = f.start({
    vertexProject: 'demo-project',
    analysisStart: plan => {
      if (!plan.args.includes('--rerender-from')) {
        requests++;
        const src = join(f.root, 'original');
        archive(src);
        const args = plan.args.filter(p => p !== '--allow-vertex-media');
        args.push('--rerender-from', join(src, 'report_data.json'));
        execFileSync('python3', args);
      } else {
        assert(!plan.args.includes('--allow-vertex-media'));
        assert(!plan.args.includes('--input'));
        execFileSync('python3', plan.args);
      }
      return 0;
    }
  });
  await client.action('plan', { spec: { skill: 'own-team-match-review', team: 'club', game: 'match', videos: [video],
    teamName: '青FC', opponentName: '赤FC', runner: 'vertex', allowVertexMedia: true } });
  const card = (await client.read()).messages.at(-1);
  const execute = { message: card.id, sha: card.plan.fields.plan_sha256 };
  await client.action('execute', execute);
  const original = (await client.idle()).messages.at(-1);
  assert.equal(original.report?.status, 'verified', original.text);
  const info = await client.dispatch('reportArtifact', { id: (await client.read()).id, message: original.id });
  assert.equal(info.canRerender, true);
  await assert.rejects(client.action('rerenderReport', { message: original.id }), { code: 'NO_REPORT' });
  await client.action('rerenderReport', { message: original.id, confirm: true });
  const updated = (await client.idle()).messages.at(-1);
  assert.equal(updated.report?.status, 'verified', updated.text);
  assert.notEqual(updated.report.run_id, original.report.run_id);
  const doc = readFileSync(join(f.root, updated.report.directory, updated.report.report), 'utf8');
  assert.match(doc, /青FC/);
  assert.match(doc, /赤FC/);
  await assert.rejects(client.action('execute', execute), { code: 'INVALID_PLAN' });
  assert.equal(requests, 1);
});


test('ADE ZIP contains only verified viewing files and rejects changed assets and missing cookies', async t => {
  const f = setup(t);
  const { ade, info, origin, get, directory } = await openReview(f);
  try {
    assert.ok(info.bundleUrl);
    assert.equal(info.quality.reviewed_count, 2);
    assert.equal((await fetch(origin + info.bundleUrl)).status, 403);
    const partial = await get(info.entryUrl.replace('index.html', 'clips/c2.mp4'), { Range: 'bytes=0-0' });
    assert.equal(partial.status, 206);
    assert.equal(await partial.text(), 'c');
    writeFileSync(join(directory, 'unrelated.txt'), 'private');
    const res = await get(info.bundleUrl);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    assert.match(res.headers.get('content-disposition'), /attachment/);
    const zipPath = f.write('review.zip', Buffer.from(await res.arrayBuffer()));
    execFileSync('python3', ['-c', [
      'import sys, zipfile',
      'with zipfile.ZipFile(sys.argv[1]) as z:',
      ' assert z.testzip() is None',
      ' assert z.read("clips/c2.mp4") == b"c2"',
      ' expected={"index.html", "blender_3d/reconstruction/viewer/index.html", "tactical_lab/full.html"}',
      ' for cid in ["c1","c2"]:',
      '  expected.update([f"clips/{cid}.mp4",f"thumbs/{cid}.jpg",f"blender_3d/reconstruction/{cid}/comparison.jpg"])',
      ' assert set(z.namelist()) == expected'
    ].join('\n'), zipPath]);
    writeFileSync(join(directory, 'thumbs/c2.jpg'), 'changed');
    assert.equal((await get(info.bundleUrl)).status, 409);
  } finally { await ade.close(); }
});

test('opponent review retains each source, splits the clip budget and separates identical video times', t => {
  const f = setup(t);
  const videos = ['first', 'second', 'third'].map(name => f.write(name + '.mp4', name));
  const opts = { playground: f.root, env: { HOME: f.base }, runner: 'vertex', team: 'a', opponent: 'b',
    videos, allowVertexMedia: true, vertexProject: 'fixture', maxClips: 10 };
  const plan = planAnalysis('opponent-scouting-gameplan', opts);
  assert.equal(plan.args.filter(x => x === '--additional-input').length, 2);
  for (const source of videos) assert.ok(plan.args.includes(source));
  assert.throws(() => planAnalysis('opponent-scouting-gameplan', { ...opts, videos: [videos[0], videos[0]] }), /distinct/);
  assert.throws(() => planAnalysis('opponent-scouting-gameplan', { ...opts, maxClips: -1 }), /max-clips/);
  const windows = f.write('selection.json', '[{"start_sec":1}]');
  const single = () => planAnalysis('opponent-scouting-gameplan', { ...opts, game: 'same', videos: videos.slice(0, 1), clipsSpec: windows });
  const before = single().manifestSha256;
  writeFileSync(windows, '[{"start_sec":31}]');
  assert.notEqual(single().manifestSha256, before);
  writeFileSync(windows, '[]');
  assert.throws(single, /clips-spec/);
  checkPython(String.raw`
import argparse
import vertex_review as vr
from review_evidence import prepare_review
from team_report import render_team_html
args=argparse.Namespace(input="one", additional_input=["two","three"],mode="opponent",clips_spec=None,match_video=None,max_clips=10)
budgets=[]
def fake(current, out, index):
 budgets.append((current.input,current.max_clips))
 return [{"id":f"v{index}_clip_01","video_index":index,"start_sec":4,"duration_sec":10}]
vr.prepare_video=fake
clips=vr.prepare_clips(args,None)
assert budgets==[("one",4),("two",3),("three",3)]
data={"clip_audits":[{"clip_id":c["id"],"observation":"サイドを前進"} for c in clips]}
view,q=prepare_review(data,clips,"opponent")
assert q["reviewed_seconds"]==30
assert view["clip_audits"][2]["timestamp_mmss"]=="映像3・00:04"
html=render_team_html(data,clips,{},"opponent",[],"","")
assert "映像1・00:04" in html and "映像3・00:04" in html
`);
});

test('player and coach reports require observed involvement before assigning praise or ratings', () => {
  checkPython(String.raw`
from review_evidence import prepare_review, indexed_annotations
from render_player_and_coach import render_player_html, render_coach_html
clips=[{"id":"c1","start_sec":4,"duration_sec":10},{"id":"c2","start_sec":40,"duration_sec":10}]
bad={"clipId":"c1","shapes":[{"type":"space","cx":0.4,"cy":0.3,"rx":0.1,"ry":0.1}]}
assert not indexed_annotations(clips,[bad,dict(bad,timeSec=11),dict(bad,timeSec=1,clipId="unknown")])
one={"clip_id":"c1","observation":"背番号不明","polarity":"unverified"}
two={"clip_id":"c2","observation":"パス成功","polarity":"strength"}
data={"clip_audits":[one,two],"strengths":[{"title":"未確認の強み","clip_ids":["c1"]},{"title":"前進","clip_ids":["c2"]}],
      "growth_points":[{"title":"逆の分類","clip_ids":["c2"]}]}
view,q=prepare_review(data,clips,"player")
assert not view["growth_points"] and len(view["strengths"])==1 and q["unlinked_items"]==2
html=render_player_html(view,clips,{},spatial_links=[])
assert "前進" in html and "未確認の強み" not in html and "判定保留" in html
view,q=prepare_review({"clip_audits":[one],"headline":"好プレー","next_match_kpis":[{"metric":"目標"}]},clips,"player")
assert not view["next_match_kpis"] and "特定できません" in view["headline"]
data={"clip_audits":[dict(two,polarity="good",active_player_ids=["a"])],
      "player_feedbacks":[{"player_id":pid,"clip_ids":["c2"],"label":pid,"scores":{"step":87}} for pid in ["a","b"]]}
view,q=prepare_review(data,clips,"coach")
assert [row["player_id"] for row in view["player_feedbacks"]]==["a"]
assert "87 / 100" in render_coach_html(view,clips,{},spatial_links=[])
`);
});

test('Vertex layout is pinned separately from full-match Antigravity templates', t => {
  const f = setup(t);
  const data = join(f.root, 'archive');
  archive(data);
  const input = { playground: f.root, env: { HOME: f.base }, runner: 'vertex', team: 'club', game: 'demo',
    rerenderFrom: join(data, 'report_data.json') };
  const plan = () => planAnalysis('soccer-ownteam', input);
  const original = plan();
  const python = f.write('env/bin/python', '#!/bin/sh\nexit 1\n');
  chmodSync(python, 0o700);
  const configured = planAnalysis('soccer-ownteam', { ...input,
    env: { HOME: f.root, TACTIXCORE_VERTEX_PYTHON: '~/env/bin/python' } });
  assert.equal(configured.python, python);
  const folder = '.agents/skills/own-team-match-review/templates/';
  f.write(folder + 'comprehensive_reference.html', 'Antigravity');
  assert.equal(plan().manifestSha256, original.manifestSha256);
  const template = readFileSync('runtime/vertex-review/templates/team_report.html', 'utf8');
  const file = f.write(folder + 'vertex_team_report.html', template + '\n<!-- customized -->');
  const changed = plan();
  assert.ok(changed.args.includes(file));
  assert.notEqual(changed.manifestSha256, original.manifestSha256);
});

test('a missing annotation backend or import failure preserves the review and keeps source URLs out of errors', () => {
  checkPython(String.raw`
from contextlib import redirect_stderr
from types import SimpleNamespace
from io import StringIO
from unittest.mock import patch
from render_vertex_report import estimate_vertex_cost
from team_report import render_team_html
import vertex_review as vr
assert not estimate_vertex_cost("gemini-4-neon", {})["estimated"]
usage=vr.sum_usage([dict(prompt_tokens=20,cached_tokens=11),dict(prompt_tokens=10,cached_tokens=9)])
assert estimate_vertex_cost("gemini-4-neon",usage)["billable_input_tokens"]==10
assert not estimate_vertex_cost("gemini-4-neon",dict(prompt_tokens=10,cached_tokens=11))["estimated"]
clip={"id":"clip_01","start_sec":0,"duration_sec":4}
def unavailable(**kwargs):
 raise RuntimeError("private detail")
with patch.dict(sys.modules, {"generate_space_annotations":SimpleNamespace(generate_space_annotations=unavailable)}):
 log=StringIO()
 with redirect_stderr(log):
  assert vr.optional_annotations(clips=[])==(None,None)
  annotations,meta=vr.optional_annotations(clips=[clip])
 assert annotations is None and meta=={"count":0,"error":"RuntimeError"} and "private detail" not in log.getvalue()
html=render_team_html({"clip_audits":[{"clip_id":"clip_01","observation":"サイドを前進"}]},[clip],{"annotation_failures":1},"own",[],"","")
assert "注釈を生成できなかった映像 1本" in html and "サイドを前進" in html
args=SimpleNamespace(input="https://youtu.be/example?token=private",additional_input=[],max_clips=4,rerender_from=None)
with patch.object(vr.subprocess, "run", return_value=SimpleNamespace(returncode=1)):
 try:
  vr.prepare_clips(args,None)
 except RuntimeError as e:
  assert "private" not in str(e) and "video 1" in str(e)
 else:
  raise AssertionError("failed import accepted")
`);
});

test('a restart setup is context only, and the printable sheet contains cited, measurable drills without scripts', () => {
  checkPython(String.raw`
import base64, re
from review_evidence import prepare_review, restart_setup, shot_status
from team_report import render_team_html
import vertex_review as vr
for schema,key in [(vr.OWN_TEAM_SCHEMA,"next_match_actions"),(vr.OPPONENT_SCHEMA,"training_menus")]:
 assert "coaching_cue" in schema["properties"][key]["items"]["required"]
 assert "restart_setup_only" in schema["properties"]["clip_audits"]["items"]["required"]
clips=[dict(id="s",start_sec=3,duration_sec=15),dict(id="k",start_sec=65,duration_sec=15)]
setup=dict(clip_id="s",event_type="corner_kick_setup",observation="キックの準備")
live=dict(clip_id="k",event_type="corner_kick",observation="ファーへキック")
assert restart_setup(setup) and not restart_setup(dict(setup,restart_setup_only=False))
assert shot_status(dict(setup,is_shot=True))!="counted"
drill=dict(priority=1,title="ファーへ",drill_name="4対4",success_criteria="5本中4本",coaching_cue="一歩奥へ",evidence_clip_ids=["s","k"])
unsupported=dict(drill,title="未確認の練習",priority=2,evidence_clip_ids=["s"])
raw=dict(clip_audits=[setup,live], next_match_actions=[drill,unsupported])
view,q=prepare_review(raw,clips,"own")
assert q["restart_setups"]==1 and q["supplemental_references"]==2 and q["unlinked_items"]==1
assert view["next_match_actions"][0]["evidence_clip_ids"]==["k"]
doc=render_team_html(raw,clips,{"team_name":"<script>alert(1)</script>"},"own",[],"","")
assert '参考映像　00:03' in doc and '▶ 01:05 の映像を見る' in doc
sheet=base64.b64decode(re.search('base64,([^"]+)" download="practice-sheet.html"',doc)[1]).decode()
assert "5本中4本" in sheet and "一歩奥へ" in sheet and "01:05" in sheet
assert not any(w in sheet for w in ["00:03","<script>","未確認の練習","<video"])
raw["next_match_actions"]=[unsupported]
assert 'download="practice-sheet.html"' not in render_team_html(raw,clips,{},"own",[],"","")
`);
});

test('Vertex dashboards count only verified evidence and retain single-video and custom template fallback', () => {
  checkPython(String.raw`
from pathlib import Path
import tempfile
from team_report import render_team_html, TEMPLATE
from render_player_and_coach import render_player_html, render_coach_html
from review_evidence import prepare_review
c = {"id":"one","video_index":2,"start_sec":35,"duration_sec":10}
clips = [c, dict(c,id="two",start_sec=40), dict(c,id="three",start_sec=60)]
audit = {"clip_id":"one", "polarity":"strength", "observation":"パスを引き出す", "active_player_ids":["p"]}
data = {"clip_audits":[audit, dict(audit, clip_id="two"), dict(audit,clip_id="three"), dict(audit,clip_id="three")],
        "neutralize_weapons":[{"title":"縦の動き", "clip_ids":["one"]},{"title":"映像なし", "clip_ids":["three"]}],
        "exploit_weaknesses":[{"title":"攻守の切り替え", "clip_ids":["two"]}],
        "training_menus":[{"title":"縦パスに対応する", "clip_ids":["one"]}],
        "player_feedbacks":[{"player_id":"p", "label":"10番", "strength":"サポート", "clip_ids":["one"]}],
        "strengths":[{"title":"サポート", "clip_ids":["one"]}],
        "headline":"映像で確認 <b>テスト</b>"}
meta={"team_name":"<青> @@BRAND@@", "opponent_name":"赤"}
doc=render_team_html(data,clips,meta,"opponent",[],"","")
dash=doc.split('id="panel-home"')[1].split('id="panel-insights"')[0]
assert "&lt;青&gt; @@BRAND@@" in dash and "<青>" not in doc
assert "<strong>2本</strong>" in dash and "<strong>0分15秒</strong>" in dash
assert "映像2・00:35" in dash and "映像なし" not in dash
assert 'data-finding-filter="weapon"' in dash and 'data-finding-filter="weakness"' in dash
assert 'data-jump-tab="3d"' not in dash and 'id="compare"' in doc
single=render_team_html(data,[c],meta,"own",[],"","")
assert 'id="compare"' not in single and 'data-pair="' not in single
with tempfile.TemporaryDirectory() as tmp:
    old=Path(tmp)/'old.html'
    old.write_text(TEMPLATE.read_text(encoding="utf-8").replace("@@BRAND@@","legacy-mark"),encoding="utf-8")
    html=render_team_html(data,[c],dict(meta,template_file=old),"own",[],"","")
    assert "legacy-mark" in html
for mode, render in [("player",render_player_html),("coach",render_coach_html)]:
    view,_ = prepare_review(data, clips, mode)
    page=render(view,clips,meta,[])
    dash=page.split('id="panel-home"')[1].split('id="panel-spatial"')[0]
    assert 'data-section="spatial"' not in dash
    assert 'data-jump-clip="one"' in dash and 'data-jump-clip="three"' not in dash
    assert 'thumbs/one.jpg' in dash and '映像2・00:35' in dash
    assert 'サポート' in dash and '&lt;b&gt;テスト&lt;/b&gt;' in dash
    empty=render({},[],meta,[])
    assert 'id="studioVideo"' not in empty and 'class="preview"' not in empty
`);
});

test('own team: statistics, role links, spatial boards and drawings share the same observed evidence', () => {
  checkPython(String.raw`
import re
from team_report import TeamReport, render_team_html
clips = [dict(id=f"e{i}", start_sec=20*i, duration_sec=8, clip_sha256=str(i)*64) for i in range(6)]
base = dict(observation="ゴール前のシュート",is_shot=True,shot_confidence="high",shot_team="own",
            is_goal=False,shot_outcome="saved")
data = dict(clip_audits=[dict(base,clip_id="e0"), dict(base,clip_id="e1",shot_team="opp",shot_outcome="off_target"),
  dict(base,clip_id="e2",play_context="shootout"), dict(base,clip_id="e3",polarity="unverified"),
  dict(base,clip_id="e4",shot_confidence="low"), dict(base,clip_id="e5",restart_setup_only=True)],
  position_evaluations=[
    dict(position="センターバック（CB）",evidence_clip_ids=["e0"],rating_1to5=4),
    dict(position="ゴールキーパー",evidence_clip_ids=["e0","e5"]),
    dict(position="FW",evidence_clip_ids=["e3","e5"],rating_1to5=5)],
  attack_defense_linkages=[
    dict(phase="attack",title="連動",clip_ids=["e0"]),
    dict(phase="transition",title="提案",clip_ids=["e3"])])
cue = dict(timeSec=3, shapes=[dict(type="space",cx=.6,cy=.4,rx=.08,ry=.02,color='red" onload="bad')])
annos = [dict(cue,clipId="e0"),dict(cue,clipId="e3")]
report = TeamReport(data,clips,"own",[dict(id="x",clipId="e3")],annos)
assert not report.scenes and not report.clips["e3"]["annotation"]
assert len(report.regular)==2 and report.quality["shootout_kicks"]==1 and report.quality["held_candidates"]==3
stats=report.audited_stats()
assert re.findall(r'class="hs-l">(\d+)',stats)==["1","1","0","0"]
assert re.findall(r'class="hs-r">(\d+)',stats)==["1","0","1","1"]
assert "自チームのシュート　·　相手GKがセーブ" in report.analytics()
assert "シュート位置の概略図" not in report.analytics()
board=report.positions(False,{})
assert board.count("stroke-dasharray=")==1 and board.count('class="rating"')==1
assert 'data-group="e0"' in board and 'data-group="e5"' not in board
growth=report.positions(True,{})
assert 'class="scope growth-matrix"' in growth and growth.count('data-open-growth=')==3
patterns=report.patterns()
assert 'data-pattern="1"' in patterns and '選手は練習用の仮配置' in patterns
assert '配置図は表示していません' in patterns and 'onload=' not in patterns
assert 'data-feature=' not in patterns
def identity(clips):
    result=render_team_html(data,clips,{},"own",[],"","",seeded_annos=annos)
    assert 'id="studio-video"' in result and "@@STUDIO_" not in result
    return re.search(r'id="studio" data-source="([a-f0-9]{64})"',result)[1]
assert identity(clips)==identity(list(reversed(clips)))  # chronological order
assert identity(clips)!=identity([dict(clips[0],clip_sha256="f"*64)]+clips[1:])
`);
});

test('meeting follows supported plans and trusted moments, with separate, self-contained illustrated sheets', () => {
  checkPython(String.raw`
from pathlib import Path
import tempfile
from team_report import TeamReport, render_team_html
from review_evidence import indexed_annotations
from generate_tactical_3d import scene_from_clip

clips=[dict(id=f"c{i}", start_sec=i*20, duration_sec=8) for i in range(1,7)]
live=dict(observation="横に展開", play_context="match", is_shot=True, shot_sec_in_clip=1,
          shot_confidence="high", shot_outcome="goal", is_goal=True, shot_team="own")
audits=[dict(live,clip_id="c1",shot_confidence="low"),dict(live,clip_id="c2"),
        dict(live,clip_id="c3",restart_setup_only=True),dict(live,clip_id="c4",play_context="non_play"),
        dict(live,clip_id="c5",play_context="shootout"),dict(live,clip_id="c6",polarity="unverified")]
plan=dict(priority=1,title="距離</script><i>確認</i>",drill_name="3対3",coaching_cue="左を確認",
          success_criteria="5回中4回",evidence_clip_ids=["c3","c2","c2","c4","c6","c1"])
data=dict(clip_audits=audits, next_match_actions=[
    dict(plan,priority=2,title="受ける前",evidence_clip_ids=["c1"]),plan,
    dict(plan,priority=3,title="保留",evidence_clip_ids=["c3","c6"])],
    attack_defense_linkages=[dict(phase="attack",title="左から",clip_ids=["c2"])])
shape=dict(type="space",cardIdx="0",cx=.45,cy=.56,rx=.12,ry=.05,label="左 <i>",color="#38bdf8")
arrow=dict(type="arrow",cardIdx=0,x1=.1,y1=.2,x2=.45,y2=.56)
anno=dict(clipId="c2",timeSec=2.5,shapes=[shape,arrow],note="左を見る。",spaceCards=[dict(spaceIdx=0,kind="中央")])
scene=dict(id="c2",clipId="c2",waitForScene=True,stillTime=2.5)
report=TeamReport(data,clips,"own",[scene],[anno,dict(anno,clipId="c4")])
assert [(p["action"],p["refs"]) for p in report.meeting]==[(0,["c2","c1"]),(1,["c1"])]
assert report.clips["c2"]["event"]==1 and report.clips["c5"]["eventLabel"]=="PK戦"
assert not report.kicks
for valid,offset in ((False,0),(True,1),(False,8),(False,False)):
    test=TeamReport(data,clips,"own",[dict(scene,kickTime=offset)],[anno])
    assert ("c2" in test.kicks)==valid
assert all(report.clips[c]["event"] is None for c in ("c1","c3","c4","c6"))
assert not report.clips["c4"]["annotation"]
assert report.clips["c2"]["annotation"]["shapes"][0]["cardIdx"]==0
ambiguous=indexed_annotations(clips,[dict(anno,shapes=[shape,dict(shape,cx=.7),arrow])])["c2"]
assert all("cardIdx" not in s for s in ambiguous["shapes"])
projected=scene_from_clip(clips[1],audits[1],ambiguous)
assert len({z["key"] for z in projected["zones"]})==2 and projected["arrows"][0]["key"] is None

with tempfile.TemporaryDirectory() as folder:
    root=Path(folder)
    path=root/report.stills["c2"]
    path.parent.mkdir(parents=True)
    def render(s=scene):
        files={}
        html=render_team_html(data,clips,{"team_name":"Test <b>"},"own",[s],"","",seeded_annos=[anno],
                              still_root=root,handouts=files)
        return html,files
    assert not render()[1]
    path.write_bytes(b"not a frame")
    assert not render()[1]
    path.write_bytes(b"\xff\xd8\xfftest\xff\xd9")
    assert not render(dict(scene,stillTime=3))[1]
    html,files=render()
    assert list(files)==["meeting-sheet.html"] and 'href="meeting-sheet.html"' in html
    assert 'class="pattern-key"' in html and 'data-compare-clips="c2 c1"' in html
    assert 'data-meeting="0"' in html and 'data-zone="1"' in html and '@@MEETING@@' not in html
    assert 'id="print-report"' in html and '@page' in html and '@@MATCH_PRINT_CSS@@' not in html
    assert "data:image/jpeg;base64" not in html and "距離</script>" not in html
    page=files["meeting-sheet.html"]
    assert page.count("<article>")==1 and page.count("data:image/jpeg;base64")==1
    assert "シュート +1秒　注釈 +2.5秒" in page and "5回中4回" in page and "左を確認" in page
    assert "Test &lt;b&gt;" in page and "距離&lt;/script&gt;" in page
    assert all(s not in page for s in ("<script","<iframe","<video","clips/",str(root),"report_data.json"))
`);
});
