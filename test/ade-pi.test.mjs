import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { setup } from '../test-support/ade.mjs';
import { fixtureKey, reply } from '../test-support/ade-stream.mjs';

test('Pi sends bounded chat history, never silently replaying local notes, attachments, or workspace instructions', async t => {
  const f = setup(t);
  const requests = [];
  f.write('AGENTS.md', 'private instructions');
  f.write('note.md', 'selected content');
  const { dispatch, send, read } = f.start({ key: fixtureKey, fetchModel: async (url, init) => {
    requests.push({ url: String(url), redirect: init.redirect, body: JSON.parse(init.body) });
    return reply(requests.length === 1 ? 'first answer' : 'second answer');
  } });
  const info = await dispatch('init');
  assert(!JSON.stringify(info).includes(fixtureKey));
  const { id } = info.thread;
  const { path, sha } = await dispatch('file', { id, path: 'note.md' });
  const first = await send('first question', { model: 'auto', attachments: [{ path, sha }] });
  assert.equal(first.text, 'first answer');
  assert.equal(first.usage.requests, 1);
  assert.equal(first.usage.usd, 0.0004);
  await send('/note private note', { model: 'mini' });
  await send('/doctor', { model: 'mini' });
  const second = await send('second question', { model: 'mini' });
  assert.equal(second.text, 'second answer');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].redirect, 'error');
  assert.equal(requests[0].body.provider.data_collection, 'deny');
  assert.equal(requests[0].body.tools, undefined);
  assert.equal(requests[1].body.model, 'openai/gpt-5-mini');
  assert.equal(requests[0].body.session_id, requests[1].body.session_id);
  assert.match(JSON.stringify(requests[0]), /selected content/);
  assert.doesNotMatch(JSON.stringify(requests), /private instructions|private note|sk-or-v1-/);
  const next = JSON.stringify(requests[1]);
  assert.match(next, /first question/);
  assert.match(next, /first answer/);
  assert.doesNotMatch(next, /selected content|分析環境の確認/);
  assert.doesNotMatch(JSON.stringify(await read()), /selected content|sk-or-v1-/);
  f.write('note.md', 'changed');
  await assert.rejects(send('no stale attachment', { model: 'auto', attachments: [{ path, sha }] }), { code: 'STALE_FILE' });
  assert.equal(requests.length, 2);
});

test('Pi tools read, propose and wait for a person to approve, with a different tool set for read-only turns', async t => {
  const f = setup(t);
  const path = 'game.mjs';
  const file = f.write(path, 'const time = 3;\n');
  const after = 'const time = 64;\n';
  const turns = [
    { name: 'workspace_read', params: { path } },
    { name: 'propose_file', params: { path, content: after } },
    'review the change', 'read only'
  ];
  const requests = [];
  const { send, action, read } = f.start({ key: fixtureKey, fetchModel: async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return reply(turns.shift());
  } });
  const answer = await send('prepare an edit', { mode: 'propose', model: 'mini' });
  assert.equal(answer.text, 'review the change');
  assert.equal(answer.usage.requests, 3);
  assert.deepEqual(answer.steps.map(s => s.label), ['読み込み', '変更案']);
  assert.deepEqual(requests[0].tools.map(t => t.function.name).sort(), ['propose_file', 'workspace_list', 'workspace_read']);
  assert.match(JSON.stringify(requests[1]), /const time = 3/);
  assert.match(JSON.stringify(requests[2]), /Pending human approval/);
  assert.equal(readFileSync(file, 'utf8'), 'const time = 3;\n');
  assert.equal((await read()).changes[0].status, 'pending');
  await action('approve', { change: answer.proposals[0] });
  assert.equal(readFileSync(file, 'utf8'), after);
  await send('what changed?', { mode: 'read', model: 'auto' });
  assert.deepEqual(requests.at(-1).tools.map(t => t.function.name).sort(), ['workspace_list', 'workspace_read']);
});

test('a failed response cannot publish an unfinished file proposal or expose transport details', async t => {
  const f = setup(t);
  let calls = 0;
  const { send, read } = f.start({ key: fixtureKey, fetchModel: async () => {
    if (++calls === 1) return reply({ name: 'propose_file', params: { path: 'new.md', content: 'partial' } });
    if (calls === 2) return reply('incomplete answer', 'openai/gpt-5-mini', 'length');
    throw new Error('transport error ' + fixtureKey);
  } });
  const failed = await send('propose', { model: 'mini', mode: 'propose' });
  assert.equal(failed.failed, true);
  assert.equal(failed.usage.requests, 2);
  assert.equal(failed.usage.usd, 0.0008);
  assert.deepEqual((await read()).changes, []);
  assert.equal((await send('again', { model: 'mini' })).failed, true);
  assert.doesNotMatch(JSON.stringify(await read()), /sk-or-v1-|incomplete answer/);
});

test('the run id scopes cancellation to one thread and three working threads can coexist', async t => {
  const f = setup(t);
  let connected;
  const started = new Promise(resolve => { connected = resolve; });
  const { dispatch, action, idle, read } = f.start({ key: fixtureKey, fetchModel: (_url, { signal }) =>
    new Promise((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      connected();
    }) });
  const ids = [(await read()).id];
  for (let i = 0; i < 3; i++) ids.push((await dispatch('create')).id);
  const start = id => action('send', { model: 'mini', mode: 'ask', prompt: 'wait' }, id);
  const jobs = await Promise.all(ids.slice(0, 3).map(start));
  await started;
  const revision = (await read(ids[0])).revision;
  const pulse = await dispatch('state', { id: ids[0], revision });
  assert.equal(pulse.unchanged, true);
  assert.equal(pulse.thread, undefined);
  assert.equal(pulse.running.id, jobs[0].runId);
  assert.equal(pulse.threads.filter(t => t.running).length, 3);
  await assert.rejects(start(ids[3]), { code: 'BUSY' });
  assert.equal((await read(ids[3])).messages.length, 0);
  await assert.rejects(start(ids[0]), { code: 'RUNNING' });
  await assert.rejects(dispatch('stop', { id: ids[0], ...jobs[1] }), { code: 'RUN_FINISHED' });
  for (const i of [1, 0, 2]) {
    await dispatch('stop', { id: ids[i], ...jobs[i] });
    assert.equal((await idle(ids[i])).messages.at(-1).stopped, true);
  }
  assert.equal((await dispatch('state', { id: ids[0], revision })).thread.running, null);
});

test('v0.92: thinkingLevel forwards OpenRouter reasoning effort and rejects invalid levels', async t => {
  const f = setup(t);
  const bodies = [];
  const { send } = f.start({ key: fixtureKey, fetchModel: async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return reply('ok');
  } });
  await send('auto question', { model: 'mini', mode: 'ask', thinkingLevel: 'auto' });
  await send('deep question', { model: 'mini', mode: 'ask', thinkingLevel: 'high' });
  await send('off question', { model: 'mini', mode: 'ask', thinkingLevel: 'off' });
  assert.equal(bodies[0].reasoning, undefined);
  assert.deepEqual(bodies[1].reasoning, { effort: 'high' });
  assert.equal(bodies[2].reasoning, undefined);
  await assert.rejects(send('bad level', { model: 'mini', mode: 'ask', thinkingLevel: 'turbo' }), { code: 'BAD_THINKING' });
});
