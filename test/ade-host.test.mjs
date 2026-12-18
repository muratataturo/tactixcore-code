import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup } from '../test-support/ade.mjs';
import { openStore, newThread } from '../src/ade/store.mjs';
import { example, matchData, metrics } from '../src/ade/match.mjs';
import { collectCandidates } from '../src/improve.mjs';

test('the offline demo connects shot events to an approved Markdown report without external calls', async t => {
  const f = setup(t);
  let calls = 0;
  const { dispatch, read, send, action } = f.start({ demo: true, key: 'unused', fetchModel() { calls++; } });
  const info = await dispatch('init');
  assert.equal(info.offline, true);
  assert.equal(info.providerAvailable, false);
  assert.equal(info.threads.length, 2);
  const { id, match, messages } = info.thread;
  assert.equal(match.sample, true);
  assert.deepEqual(metrics(match.shots), { attempts: 12, goals: 2, onTarget: 6, xg: '1.86' });
  const report = messages.at(-1);
  assert.equal(match.shots.find(s => s.id === report.focus).minute, 64);
  assert.match(report.text, /0\.57/);
  assert.match(report.text, /1\.29/);
  assert.match(report.text, /\+0\.72/);
  assert.match((await send('/match 1')).text, /5本/);
  assert.match((await send('後半のxG')).text, /7本/);
  assert.match((await send('/match 0 田中')).text, /4本/);
  assert.match((await send('田中の後半のシュートは？')).text, /0\.69/);
  assert.match((await send('/doctor')).text, /対戦相手スカウティング/);
  await assert.rejects(send('hello', { model: 'auto' }), { code: 'NO_KEY' });
  await action('reportDraft', { message: report.id });
  const c = (await read(id)).changes[0];
  assert(!existsSync(join(f.root, c.path)));
  await action('approve', { change: c.id });
  const text = readFileSync(join(f.root, c.path), 'utf8');
  assert.match(text, /サンプル/);
  assert(text.includes(report.text));
  assert.equal(calls, 0);
});

test('the shot schema validates ranges, retains stoppage time, and rejects cross-match actions', async t => {
  const f = setup(t);
  for (const data of [{ shots: [] }, { shots: [null] }, ...[{ x: 101 }, { fromY: undefined },
    { xg: 1.1 }, { half: 0 }, { result: 'toString' }, { minute: -1 }, { videoSeconds: -1 },
    { videoSeconds: 'invalid' }].map(edit => ({ shots: [{ ...example.shots[0], ...edit }] }))]) {
    assert.throws(() => matchData({ ...example, ...data }));
  }
  const custom = { ...example, sample: false, team: 'Club',
    shots: [{ ...example.shots[0], half: 1, minute: 48, videoSeconds: 37.25 }] };
  assert.equal(matchData(custom).shots[0].videoSeconds, 37.25);
  const path = 'cup.json';
  f.write(path, JSON.stringify(custom));
  const first = f.start();
  const { id } = await first.dispatch('create', { sample: true });
  const old = (await first.read(id)).messages.at(-1);
  const { sha } = await first.dispatch('file', { id, path });
  await first.action('match', { path, sha }, id);
  assert.match((await first.send('/match 1', {}, id)).text, /48分/);
  assert.match((await first.send('/match 2', {}, id)).text, /記録されていません/);
  await assert.rejects(first.action('reportDraft', { message: old.id }, id), { code: 'STALE_MATCH' });
  f.write(path, JSON.stringify({ ...custom, team: 'West' }));
  await assert.rejects(first.action('match', { path, sha }, id), { code: 'STALE_FILE' });
  await first.host.close();
  const reopened = f.start({ matchPath: path });
  const selected = (await reopened.dispatch('init')).thread;
  assert.equal(selected.match.team, 'West');
  await reopened.host.close();
  assert.equal((await f.start({ matchPath: path }).dispatch('init')).thread.id, selected.id);
});

test('thread history persists, forks at the selected turn and rejects stale tabs or accidental reactivation', async t => {
  const f = setup(t);
  const c = f.start();
  const { id, revision } = await c.read();
  assert.throws(() => f.start(), { code: 'IN_USE' });
  await c.action('rename', { title: '決定機' }, id);
  await c.action('pin', {}, id);
  await assert.rejects(c.dispatch('archive', { id, revision }), { code: 'STALE_THREAD' });
  const note = await c.send('/note ゴール前', {}, id);
  await c.action('draft', { path: 'new.txt', sha: null, text: 'pending' }, id);
  await c.send('/files', {}, id);
  const copy = await c.action('fork', { message: note.id }, id);
  const fork = await c.read(copy.id);
  assert.deepEqual(fork.messages, [note]);
  assert.deepEqual(fork.changes, []);
  assert.equal(fork.mode, 'ask');
  await c.action('archive', {}, id);
  await assert.rejects(c.action('pin', {}, id), { code: 'ARCHIVED' });
  await c.action('archive', {}, copy.id);
  assert.equal((await c.read()).archived, false);
  await c.host.close();
  const next = f.start();
  const restored = await next.read(id);
  assert.equal(restored.title, '決定機');
  assert.equal(restored.archived, true);
  assert.equal(restored.changes[0].status, 'pending');
  await next.action('archive', {}, id);
  assert.equal((await next.read()).id, id);
});

test('a crash leaves an interrupted turn, with no automatic replay', async t => {
  const f = setup(t);
  const db = openStore(f.profile, f.root, f.root);
  const item = newThread();
  db.save({ ...item, running: 'pending' });
  db.close();
  assert.equal(statSync(join(db.dir, 'threads.sqlite')).mode & 0o777, 0o600);
  const c = f.start();
  const thread = await c.read(item.id);
  assert.equal(thread.running, null);
  assert.match(thread.messages[0].text, /再送していません/);
});

test('Skill review exposes only rebuilt proposals and redacted metadata, without changing STOP', async t => {
  const f = setup(t);
  const c = f.start();
  assert.equal((await c.dispatch('reviews')).items.length, 0);
  const state = '.local/autonomy/';
  const stop = f.write(state + 'STOP.json', '{}');
  const [item] = collectCandidates(['a', 'b', 'c'].map(v => ({
    kind: 'missing_evidence', skill_id: 'soccer-ownteam', trace_id: v.repeat(32), reviewed: true
  })));
  const candidate = item.candidate_id;
  const file = f.write(state + 'tactixcore-code-candidates/' + candidate + '.json', JSON.stringify(item));
  const reviews = await c.dispatch('reviews');
  assert.equal(reviews.stopped, true);
  assert.equal(reviews.items[0].evidence_count, 3);
  const diff = await c.dispatch('review', { candidate });
  assert.deepEqual(diff.summary, reviews.items[0]);
  assert.match(diff.parts.at(-1).text, /集計対象/);
  assert.doesNotMatch(JSON.stringify([reviews, diff]), /source_trace_ids|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  writeFileSync(file, JSON.stringify({ ...item, skill_markdown: 'unreviewed' }));
  await assert.rejects(c.dispatch('review', { candidate }), { code: 'INVALID_REVIEW' });
  assert.equal((await c.dispatch('reviews')).invalid, 1);
  assert.equal(readFileSync(stop, 'utf8'), '{}');
});
