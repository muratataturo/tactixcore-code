import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const check = (body) => execFileSync('python3', ['-c', String.raw`
import sys, json
from pathlib import Path
import tempfile
sys.path.insert(0,'runtime/vertex-review/scripts')
from coach_evidence import VIEWER, attach_coach_sources, coach_scenes, reconcile_coach_audits
from review_evidence import prepare_review
from report_bundle import sha256
` + body]);

test('Coach: leaving 3D pauses its clock without destroying a pending or loaded scene', () => {
  const source = readFileSync(new URL('../runtime/vertex-review/templates/coach_session.html', import.meta.url), 'utf8');
  const functions = ['switchTab', 'pauseEmbedded'].map(name => {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    return source.slice(start, source.indexOf('\n}', start) + 2);
  }).join('\n');
  for (const mode of ['loading', 'playing', 'buffering', 'paused', 'board']) {
    let toggled = 0;
    const video = { paused: !['playing', 'board'].includes(mode), pause() { this.paused = true; } };
    const play = { getAttribute: () => mode === 'paused' ? '再生' : '停止', click() { toggled++; } };
    const doc = {
      getElementById: id => ({ referenceVideo: mode === 'board' ? null : video, play })[id],
      querySelectorAll: () => [video],
    };
    const frame = { dataset: {selectedUrl: 'scene'}, src: 'scene', contentDocument: mode === 'loading' ? null : doc };
    const elements = {'panel-players': {}, 'lab3d-frame': frame, 'lab3d-host': {hidden: false}};
    const context = {
      activeTab: 'lab3d', byId: id => elements[id], window: {scrollTo() {}},
      document: {body: {dataset: {}}, querySelectorAll: () => [], querySelector: () => null},
    };
    runInNewContext(functions + "\nswitchTab('players');", context);
    assert.equal(context.activeTab, 'players');
    assert.equal(elements['lab3d-host'].hidden, true);
    assert.equal(frame.dataset.selectedUrl, 'scene');
    assert.equal(frame.src, 'scene');
    assert.equal(video.paused, true);
    assert.equal(toggled, ['playing', 'buffering'].includes(mode) ? 1 : 0);
  }
});

test('Coach: a verified goal cannot be labelled as a loss, failed shot or improvement', () => {
  check(String.raw`
clip = dict(id='c', start_sec=15, coach_source=dict(kind='goal'))
obs = dict(clip_id='c', active_player_ids=['p'], polarity='good', observation='右へ展開、折り返して得点。')
for audit in [dict(obs,polarity='issue'),dict(obs,observation='パスがインターセプトされボールロストとなった。'),
              dict(obs,coaching_note='ボールロストになった'),dict(obs,title='得点には至らなかった')]:
    checked=reconcile_coach_audits([audit],[clip])
    assert checked[0]['polarity']=='unverified' and checked[0]['review_reason']=='goal_conflict'
    assert not checked[0]['active_player_ids'] and checked==reconcile_coach_audits(checked,[clip])
    data=dict(clip_audits=checked,player_feedbacks=[dict(player_id='p',clip_ids=['c'])])
    view,_=prepare_review(data,[clip],'coach')
    assert not view['player_feedbacks']
assert reconcile_coach_audits([obs], [clip]) == [obs]
issue=dict(obs,polarity='issue',observation='ボールをロストした。')
assert reconcile_coach_audits([issue], [dict(id='c')])==[issue]
assert reconcile_coach_audits([issue], [dict(clip,coach_source=dict(kind='chance'))])==[issue]
assert reconcile_coach_audits([dict(obs,polarity='unverified')],[clip])[0]['polarity']=='unverified'
`);
});

test('Coach: distinguish participants, match-specific shirts and remaining evidence gaps', () => {
  check(String.raw`
from coach_evidence import coach_coverage
roster=[dict(id='a',match_numbers={'M1':5,'M2':9}),dict(id='b',match_numbers={'M1':9,'M2':11}),
        dict(id='c',match_numbers={'M1':6})]
clips=[dict(id='x',duration_sec=10,coach_source=dict(match='M1',kind='goal')),
       dict(id='y',duration_sec=12,coach_source=dict(match='M2',kind='play'))]
person=dict(player_id='a',shirt_number=5,title='pass',aspect='support',observation='pass to the right',
            coaching_note='go again',at_sec=3.5,identity_at_sec=1.1,identity_evidence='readable shirt',
            focus=[.51,.23,.1])
second=dict(person,player_id='b',shirt_number=9,title='finish',observation='one touch finish')
row=dict(clip_id='x',active_player_ids=['a','b'],polarity='good',observation='goal',
         player_observations=[person,second])
issue=dict(row,clip_id='y',polarity='issue',observation='late support',
           player_observations=[dict(person,shirt_number=9)])
checked=reconcile_coach_audits([row,issue],clips,roster)
assert checked[0]['active_player_ids']==['a','b'] and checked[1]['active_player_ids']==['a']
assert checked==reconcile_coach_audits(checked,clips,roster)
stats=coach_coverage(checked+[checked[0]],roster)
assert stats['players']==dict(a=dict(good=1,issue=1),b=dict(good=1,issue=0),c=dict(good=0,issue=0))
assert stats['missing_good']==['c'] and stats['missing_issue']==['b','c']
for invalid in ([],None,[person,person],[person,dict(second,shirt_number=5)],
                [dict(person,shirt_number=9)],[dict(person,player_id='unknown')],
                [dict(person,at_sec=10)],[dict(person,at_sec=True)],[dict(person,identity_at_sec=-1)],
                [dict(person,identity_evidence=' ')],[dict(person,coaching_note='')],
                [dict(person,polarity='issue')],[dict(person,observation='ボールロストとなった。')]):
    result=reconcile_coach_audits([dict(row,player_observations=invalid)],clips,roster)[0]
    assert result['polarity']=='good' and result['active_player_ids']==[] and not result['player_observations']
assert reconcile_coach_audits([dict(row,active_player_ids=[])],clips,roster)[0]['active_player_ids']==[]
ambiguous=roster+[dict(id='another',match_numbers={'M1':5})]
assert reconcile_coach_audits([row],clips,ambiguous)[0]['active_player_ids']==['b']
assert reconcile_coach_audits([row],clips,roster+[roster[0]])[0]['active_player_ids']==['b']
bad_mark=dict(person,focus=[.5,1.2,.15])
result=reconcile_coach_audits([dict(row,player_observations=[bad_mark])],clips,roster)[0]
assert result['active_player_ids']==['a'] and 'focus' not in result['player_observations'][0]
`);
});

test('Coach: link an independent 3D catalog via matching bytes, and keep separate synchronized replays', () => {
  check(String.raw`
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    def write(name,value='data'):
        path=root/name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(value if isinstance(value,str) else json.dumps(value))
        return path
    path=write('clips/c.mp4')
    write('clips_manifest.json',[dict(id='c',file='clips/c.mp4',kind='goal',scene3d='a',match='M2')])
    clips=[dict(id='c',clip_sha256=sha256(path))]
    attach_coach_sources(clips,root)
    assert clips[0]['coach_source']==dict(kind='goal',scene3d='a',match='M2')
    write(VIEWER+'/index.html')
    write(VIEWER+'/assets/catalog.json',dict(clips=[dict(id=s) for s in ('z','a','b','bad','a')]))
    for sid in ['a','z','b']:
        write(VIEWER+'/assets/'+sid+'.json', dict(clip=sid,blender_geometry=sid+'.glb',
              motion_file=sid+'.motion.json',reference_video='./clips/'+sid+'.mp4'))
        write(VIEWER+'/assets/'+sid+'.glb')
        write(VIEWER+'/assets/'+sid+'.motion.json')
        if sid!='b':write(VIEWER+'/clips/'+sid+'.mp4')
    write('tactical_lab/index.html')
    write('tactical_lab/api/catalog.json',dict(scenes=[dict(id='a')]))
    write('tactical_lab/api/scenes/a.json',dict(id='a'))
    items=coach_scenes(root,clips)
    assert [(s['id'],s['clip_id']) for s in items]==[('z',None),('a','c')]
    assert 'board' not in items[0] and items[1]['board']=='tactical_lab/index.html#a'
    assert items[1]['viewer'].endswith('index.html?clip=a&scene=a')
    assert items[0]['video'].endswith('viewer/clips/z.mp4')
    path.write_text('different match')
    attach_coach_sources(clips,root)
    assert 'coach_source' not in clips[0] and all(s['clip_id'] is None for s in coach_scenes(root,clips))
    write('training_3d/index.html')
    write('training_3d/data/c.json',dict(title='practice'))
    assert coach_scenes(root, clips)[0]['viewer']=='training_3d/index.html?scene=c'
`);
});

test('Coach: official report has no stale summaries or annotations for a withheld result', () => {
  check(String.raw`
from render_skill_templates import render_official_coach_html
from unittest.mock import patch
header="""<!doctype html><head><title>example</title></head><body><section class="hero">EXAMPLE</section>
<section class="panel" id="panel-studio">__CLIP_COUNT__</section><script>
function esc(s){}function switchTab(id){}
var modalBg = null;function bindClipButtons(){}
var vid = document.getElementById('studio-vid');/* Init */</script>
<script data-sn-responsive-js="v2"></script></body></html>"""
data=dict(clip_audits=[dict(clip_id='c',polarity='issue',active_player_ids=['p'],observation='STALE_LOSS')],
          coaching_tempo=[dict(topic='STALE_TOPIC',clip_ids=['c'])],
          player_feedbacks=[dict(player_id='p',clip_ids=['c'],focus='STALE_FOCUS')])
clip=dict(id='c',coach_source=dict(kind='goal'),start_sec=23,duration_sec=10)
with patch('render_skill_templates._extract_html_template', return_value=header):
    page=render_official_coach_html(Path('.'),data,[clip],{'team_name':'Team'},roster_players=[dict(id='p')],
        initial_annotations=[dict(clipId='c',timeSec=2,note='STALE_NOTE')])
    assert not any(word in page for word in ('STALE_', 'EXAMPLE','__CLIP_COUNT__','@@CLIPS@@'))
    assert '"cat":"unverified"' in page and '"good_count":0' in page and '"issue_count":0' in page
    assert "clips/c.mp4" in page
    # A surviving team/individual citation must not restore the withdrawn personal summary.
    verified=dict(player_id='p',shirt_number=6,identity_evidence='PRIVATE',identity_at_sec=.4,at_sec=.6,
                  title='run',aspect='move',observation='action</script>',coaching_note='cue',focus=[.2,.3,.1])
    data['clip_audits'].append(dict(clip_id='d',polarity='good',active_player_ids=['p'],observation='team',
                                   player_observations=[verified]))
    data['player_feedbacks'][0].update(clip_ids=['c','d'],focus_clip_id='c',one_min_message='STALE_MESSAGE')
    page=render_official_coach_html(Path('.'),data,[clip,dict(clip,id='d',coach_source=dict(match='M'))],
        {'team_name':'Team'},roster_players=[dict(id='p',match_numbers={'M':6})])
    assert not any(word in page for word in ('STALE_', 'PRIVATE', 'action</script>', 'identity_at_sec'))
    people=json.loads(page.split("var PLAYERS = ")[1].split(";\n")[0])
    assert people[0]['primary']=={'good':'d'} and people[0]['match_numbers']=={'M':6}
    assert people[0]['weapon']=='action</script>' and not people[0]['issue']
    assert people[0]['events'][0]['focus']==[.2,.3,.1] and people[0]['events'][0]['shirt_number']==6
`);
});
