import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAde } from '../src/ade/server.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function archive(dir, mode = 'own', media = {}) {
  mkdirSync(join(dir, 'clips'), { recursive: true });
  mkdirSync(join(dir, 'thumbs'), { recursive: true });
  const clips = ['c1', 'c2'].map((id, i) => {
    const bytes = media.mp4 || id;
    writeFileSync(join(dir, 'clips', id + '.mp4'), bytes);
    writeFileSync(join(dir, 'thumbs', id + '.jpg'), media.jpg || 'image');
    return { id, start_sec: i * 30, duration_sec: 10, clip_sha256: sha(bytes) };
  });
  const data = JSON.stringify({
    clip_audits: clips.map(c => ({ clip_id: c.id, observation: '横へパス</script><b>test</b>', is_shot: false })),
    next_match_actions: [{ priority: 1, title: '守備の距離', drill_name: '3対3', success_criteria: '4回中3回', evidence_clip_ids: ['c2'] }],
    tactical_findings: [{ title: 'テスト', clip_ids: ['c2'], category: 'strength' }],
    neutralize_weapons: [{ title: '縦パス', counter_rule: '縦を切る', clip_ids: ['c1'] }],
    training_menus: [{ title: '守備', focus: '背後', success_criteria: '5回中4回', clip_ids: ['c1'] }]
  });
  writeFileSync(join(dir, 'report_data.json'), data);
  writeFileSync(join(dir, 'initial_annotations.json'), JSON.stringify([{ clipId: 'c2', timeSec: 2.5,
    shapes: [{ type: 'space', cx: .6, cy: .45, rx: .1, ry: .04, color: '#4ade80' }] }]));
  writeFileSync(join(dir, 'vertex_audit.json'), JSON.stringify({
    schema: 'vertex-review-audit/v2', mode, clips, clips_count: clips.length, report_data_sha256: sha(data),
    vertex: { model_requested: 'gemini-4-neon', thinking_level: 'low', usage: {} }
  }));
  return data;
}

// Drive the real ADE HTTP API and native renderer with local synthetic data.
// The first request simulates a completed inference. Replay uses the normal command.
export async function openReview(f, media = {}, start = startAde) {
  const video = f.write('source.mp4', 'local fixture');
  const source = join(f.root, 'archive');
  archive(source, 'own', media);
  const ade = await start({
    root: f.root, profile: f.profile, vertexProject: 'fixture', studio: 'off', port: 0,
    env: { PATH: process.env.PATH, HOME: f.base, CLOUDSDK_CONFIG: join(f.base, 'no-gcloud') },
    analysisStart: plan => {
      const args = plan.args.filter(p => p !== '--allow-vertex-media');
      if (!args.includes('--rerender-from')) args.push('--rerender-from', join(source, 'report_data.json'));
      execFileSync('python3', args, { env: { PATH: process.env.PATH, HOME: f.base } });
      return 0;
    }
  });
  try {
    const { origin, hash } = new URL(ade.url);
    let cookie;
    const post = async (op, data = {}) => {
      const res = await fetch(origin + '/api/' + op, {
        method: 'POST', body: JSON.stringify(data),
        headers: { Authorization: 'Bearer ' + hash.slice(1), Origin: origin, 'Content-Type': 'application/json' }
      });
      if (op === 'reportArtifact') cookie = res.headers.get('set-cookie')?.split(';')[0];
      const payload = await res.json();
      assert.equal(res.status, 200, payload.code);
      return payload;
    };
    const { thread: initial } = await post('init');
    const id = initial.id;
    await post('plan', { id, revision: initial.revision, spec: { skill: 'own-team-match-review',
      team: 'club', teamName: '青FC', ownKit: '青', opponentName: '赤FC', videos: [video],
      runner: 'vertex', allowVertexMedia: true } });
    const { thread } = await post('state', { id });
    const card = thread.messages.at(-1);
    await post('execute', { id, revision: thread.revision, message: card.id, sha: card.plan.fields.plan_sha256 });
    const deadline = Date.now() + 10000;
    let report;
    do {
      const latest = await post('state', { id });
      if (!latest.thread.running) { report = latest.thread.messages.at(-1); break; }
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    assert.equal(report?.report?.status, 'verified', report?.text);
    const info = await post('reportArtifact', { id, message: report.id });
    const get = (route, headers = {}) => fetch(origin + route, { headers: { cookie, ...headers } });
    return { ade, info, get, origin, directory: join(f.root, report.report.directory, 'engine') };
  } catch (error) {
    await ade.close();
    throw error;
  }
}
