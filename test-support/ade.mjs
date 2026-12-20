import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHost } from '../src/ade/host.mjs';

export function setup(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ade fixture ')));
  const root = join(base, 'club');
  const profile = join(base, 'profile');
  mkdirSync(root);
  const hosts = new Set();
  t.after(async () => {
    try { await Promise.all([...hosts].map(h => h.close())); }
    finally { rmSync(base, { recursive: true, force: true }); }
  });
  function write(path, text, options) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, options);
    return file;
  }
  function start(options = {}) {
    const host = createHost({ root, profile, env: { CLOUDSDK_CONFIG: join(base, 'no-gcloud') }, ...options });
    hosts.add(host);
    return client(host);
  }
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null',
    '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args],
  { cwd: root, encoding: 'utf8', env: { HOME: base, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  return { base, root, profile, write, start, git };
}

export function client(host) {
  const { dispatch } = host;
  const read = async id => (await dispatch('state', { id })).thread;
  const action = async (op, data = {}, id) => {
    const t = await read(id);
    return dispatch(op, { id: t.id, revision: t.revision, ...data });
  };
  async function idle(id) {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const cursor = host.cursor;
      const t = await read(id);
      if (!t.running) return t;
      if (host.cursor !== cursor) continue;
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); unsubscribe(); resolve(); };
        const timer = setTimeout(finish, 300);
        const unsubscribe = host.onChange(finish);
      });
    }
    assert.fail('ADE did not finish the operation');
  }
  async function send(prompt, extra = {}, id) {
    const t = await read(id);
    await action('send', { model: 'local', mode: 'ask', prompt, ...extra }, t.id);
    return (await idle(t.id)).messages.at(-1);
  }
  return { host, dispatch, action, read, idle, send };
}

export function fixtureAnalysis(f) {
  const engine = 'dataset_collector/ownteam_analysis_adk';
  const entry = f.write(engine + '/src/ownteam_analysis_adk/cli.py', '# stub');
  f.write(engine + '/.venv/bin/python', '# stub', { mode: 0o700 });
  mkdirSync(join(f.root, 'temp/ownanalysis'), { recursive: true });
  mkdirSync(join(f.root, 'items'));
  f.write('records.json', '{}');
  const spec = { skill: 'soccer-ownteam', team: 'club', game: 'match1', input: 'input.json' };
  const input = f.write(spec.input, JSON.stringify({ schema: 1, team_id: spec.team, game_id: spec.game,
    skill: spec.skill, team_name: 'Fixture', items: 'items', videos: 'records.json',
    detections: 'records.json', keypoints: 'records.json' }));
  return { spec, entry, input };
}
