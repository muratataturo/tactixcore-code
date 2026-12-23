import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

test('v0.134.0: generate_tactical_3d builds interactive 3D viewer, Tactical Lab, scenes.json, and escapes JSON', () => {
  const py = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path('runtime/vertex-review/scripts').resolve()))
from generate_tactical_3d import generate_tactical_3d

with tempfile.TemporaryDirectory() as td:
    run_dir = Path(td)
    (run_dir / 'thumbs').mkdir()
    # Minimal placeholder thumb
    (run_dir / 'thumbs' / 'clip_01.jpg').write_bytes(b'\\xff\\xd8\\xff\\xd9')
    (run_dir / 'thumbs' / 'clip_02.jpg').write_bytes(b'\\xff\\xd8\\xff\\xd9')
    clips = [
        {'id': 'clip_01', 'mmss': '03:15', 'start_sec': 195, 'video_index': 2, 'duration_sec': 16.0},
        {'id': 'clip_02', 'mmss': '12:40', 'duration_sec': 14.0},
    ]
    report_data = {
        'clip_audits': [
            {'clip_id': 'clip_01', 'timestamp_mmss': '03:15', 'event_type': 'シュート', 'is_shot': True, 'observation': '右サイド</script>突破'},
            {'clip_id': 'clip_02', 'timestamp_mmss': '12:40', 'event_type': '守備', 'shot_team': 'opp', 'observation': '背後の対応'},
        ]
    }
    seeded = [{
        'clipId': 'clip_01',
        'note': '右ハーフスペース', 'timeSec': 4.25,
        'shapes': [
            {'type': 'space', 'cx': 0.65, 'cy': 0.55, 'rx': 0.08, 'ry': 0.04, 'color': '#38bdf8', 'label': '右ハーフ', 'cardIdx': 0},
            {'type': 'arrow', 'x1': 0.45, 'y1': 0.62, 'x2': 0.65, 'y2': 0.55, 'color': '#facc15', 'cardIdx': 0},
        ],
        'spaceCards': [{'spaceIdx': 0, 'kind': '確実なチャンス', 'space': 'CBとSBの間'}]
    }]
    seeded.append(dict(seeded[0], clipId='clip_02', timeSec=14.0))  # Outside the available frames.
    meta = generate_tactical_3d(clips, report_data, seeded, run_dir, team_name='Demo FC <i> @@SCENES_JSON@@')
    assert meta['generated'] is True and meta['count'] == 2
    assert meta['source'] == 'vertex_estimated'
    viewer = (run_dir / 'blender_3d/reconstruction/viewer/index.html').read_text(encoding='utf-8')
    lab = (run_dir / 'tactical_lab/full.html').read_text(encoding='utf-8')
    scenes_doc = json.loads((run_dir / 'blender_3d/reconstruction/viewer/assets/scenes.json').read_text(encoding='utf-8'))
    assert '</script>突破' not in viewer
    assert '\\\\u003c/script>突破' in viewer
    assert 'Vertex AI 推定 3D' in viewer
    assert 'data-cam="shoulder"' in viewer and 'id="subject"' in viewer and 'id="orbit"' in viewer
    assert 'id="scene-list"' in lab and 'id="pitch"' in lab
    assert 'Voronoi' in lab and '12×8 xT' in lab
    first, second = scenes_doc['scenes']
    assert 'Demo FC &lt;i&gt; @@SCENES_JSON@@' in viewer and 'Demo FC &lt;i&gt; @@SCENES_JSON@@' in lab
    assert 'id="annotation-ink"' in viewer and 'id="video"' in viewer
    assert first['time'] == '映像2・03:15' and first['timeSec'] == 4.25
    assert first['source'] == 'vertex_estimated' and len(first['ink']) == 2
    assert first['zones'][0]['key']==first['arrows'][0]['key']=='0'
    x,y=first['zones'][0]['pin']
    assert 0<x<105 and 0<y<68
    assert first['still'] is False and second['still'] is False  # No MP4 available
    assert '@@FRAME_INK@@' not in viewer and 'function paintFrame(' in viewer
    assert 'id="preview-layout"' in lab and 'id="layout-swap"' in viewer
    assert len(first['tokens']) == len({(t["x"], t["y"]) for t in first["tokens"]})
    assert second['source'] == 'formation_example' and second['ink'] == [] and second['timeSec'] is None
    assert (run_dir / 'blender_3d/reconstruction/clip_01/comparison.jpg').is_file()
    assert (run_dir / 'blender_3d/reconstruction/clip_02/comparison.jpg').is_file()
    first_row = report_data["clip_audits"][0]
    for invalid in ([first_row, first_row], [dict(first_row,polarity='unverified')], [dict(first_row,observation=" ")]):
        result = generate_tactical_3d(clips, {"clip_audits":invalid}, seeded, run_dir / "excluded")
        assert result == {"generated":False, "count":0}
        assert not (run_dir / "excluded").exists()
print('TACTICAL_3D_OK')
`;
  const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.match(out, /TACTICAL_3D_OK/);
});

test('v0.134.0: artifacts dashboard supports wide panel, 3D/Lab launch cards, KPIs, and clean 404 headers', () => {
  const panels = readFileSync(new URL('../src/ade/ui/panels.mjs', import.meta.url), 'utf8');
  assert.match(panels, /wide-panel/);
  assert.match(panels, /artifact-kpis/);
  assert.match(panels, /artifact-launch-grid/);
  assert.match(panels, /artifact-thumb-grid/);
  assert.match(panels, /has3dViewer/);
  assert.match(panels, /hasTacticalLab/);
  assert.doesNotMatch(panels, /style[:=]/);

  const css = readFileSync(new URL('../src/ade/ui/enhancements.css', import.meta.url), 'utf8');
  assert.match(css, /#shell\.wide-panel #panes/);

  const server = readFileSync(new URL('../src/ade/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /Artifact not found/);

  const render = readFileSync(new URL('../runtime/vertex-review/scripts/render_vertex_report.py', import.meta.url), 'utf8');
  assert.match(render, /blender_3d\/reconstruction\/viewer\/assets\/scenes\.json/);
  assert.match(render, /Vertex AI 推定座標ベースの 3D空間・Tactical Lab/);
});
