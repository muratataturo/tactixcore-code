import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { basename, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { realpathSync } from 'node:fs';
import pkg from '../../package.json' with { type: 'json' };
import { digest } from '../analysis-plan.mjs';
import { reviewCandidates } from '../improve.mjs';
import { openStore, newThread, message } from './store.mjs';
import { openWorkspace, checkout, changes, allowedText, isCheckout } from './workspace.mjs';
import { analysisService } from './analysis.mjs';
import { ensure, messageFor, line } from './errors.mjs';
import { example, matchData } from './match.mjs';
import { localReply, matchAnswer, skillNames } from './local.mjs';
import { models } from './models.mjs';
import { studioService } from './studio.mjs';
import { checkFile, checkProject } from './checks.mjs';

function summarize(change) {
  const { before, after, ...summary } = change;
  return { ...summary, created: before === null };
}

function historyFor(thread, studioSha) {
  const questions = new Map(thread.messages.filter(m => m.role === 'user').map(m => [m.id, m]));
  return thread.messages.filter(m => m.via === 'pi' && questions.has(m.parent) && !m.failed
    && questions.get(m.parent).studioSha === studioSha)
    .map(m => ({ at: m.at, question: questions.get(m.parent).text, answer: m.text }));
}

function byId(items, id) {
  const selected = items.find(item => item.id === id);
  ensure(selected, 'MISSING_ITEM', '選択した項目が見つかりません。', 404);
  return selected;
}

function matchForFile(file) {
  try { return matchData(JSON.parse(file.text)); }
  catch { ensure(false, 'BAD_MATCH', 'tactixcore-shots/v1 形式の JSON ファイルを選んでください。'); }
}

const question = '前半と後半で、チャンスの質はどう変わった？';
function sampleThread(match, demo) {
  const t = newThread(demo ? 'シュートと決定機の分析' : 'シュート分析');
  t.match = match;
  const prompt = message('user', demo ? question : 'シュートと決定機を集計して');
  const answer = matchAnswer(match);
  t.messages.push(prompt, message('assistant', answer.text, { ...answer, via: 'local', parent: prompt.id,
    steps: [{ label: 'シュート記録を集計', detail: match.shots.length + '件' }] }));
  return t;
}

export function createHost(options) {
  const { root, playground = root, profile, envFile, key, env = process.env, demo = false, matchPath,
    fetchModel, analysisStart } = options;
  const main = openWorkspace(root, { envFile, profile });
  const field = realpathSync(playground);
  const offline = !!(demo || options.offline);
  ensure([undefined, 'dev', 'off'].includes(options.studio));
  const testsEnabled = !offline && options.allowTests === true;
  const analysis = analysisService(field, env, { keyAvailable: !!key && !offline, offline, start: analysisStart });
  const match = matchPath ? matchForFile(main.read(matchPath)) : demo ? matchData(example) : null;
  const inside = (base, path) => {
    const rel = relative(base, path);
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
  };
  ensure(profile && !inside(resolve(profile), main.root), 'PROFILE', '保存用プロファイルを作業領域には指定できません。');
  const studio = studioService(profile, { enabled: !offline && options.studio !== 'off',
    transport: options.fetchStudio, opener: options.openStudioBrowser });
  const store = openStore(profile, main.root, field);
  const jobs = new Map();
  const signal = new EventEmitter();
  signal.setMaxListeners(40);
  let cursor = 0;
  let closed = false;
  let closing;

  function publish() { signal.emit('update', ++cursor); }
  function save(t, beforeCommit) {
    if (t.match) t.matchKey = digest(JSON.stringify(t.match));
    t.pending = t.changes.filter(c => c.status === 'pending').length;
    store.save(t, beforeCommit);
    publish();
    return t;
  }

  let startingThread;
  try {
    const items = store.list();
    if (match) startingThread = items.find(t => !t.archived && t.matchKey === digest(JSON.stringify(match)))?.id;
    if (match ? !startingThread : !items.some(t => !t.archived)) {
      if (demo) {
        if (options.demoEdit) {
          const { path, after } = options.demoEdit;
          const dev = newThread('前後半の集計を実装');
          const edit = main.draft(path, after, main.read(path).sha);
          dev.changes.push(edit);
          dev.messages.push(message('user', '分析で使った前後半の比較を、次の試合でも使えるようにして。'),
            message('assistant', [
              '### 前後半のシュートを比較',
              '集計関数に時間帯の指定を追加し、1本あたりの xG を返す変更案です。前半の追加時間は記録の half を優先します。',
              '| 対象 | 本数 | 合計 xG | xG / 本 |\n| --- | ---: | ---: | ---: |\n| 前半 | 5 | 0.57 | 0.11 |\n| 後半 | 7 | 1.29 | 0.18 |',
              '0本の時間帯では平均が計算できないため、値を空にします。差分を開いて構文を確認し、反映や取り消しを試せます。'
            ].join('\n\n'), { via: 'local', model: 'デモの変更例', proposals: [edit.id],
              steps: [{ label: '集計対象', detail: 'shots.json' }, { label: '変更案', detail: path }] }));
          save(dev);
        }
        const notes = newThread('次の試合の確認事項');
        notes.messages.push(message('note', '映像で 64 分のラストパスと、その前の選手の動きを確認する。'));
        save(notes);
      }
      startingThread = save(match ? sampleThread(match, demo) : newThread()).id;
    }
  } catch (error) { store.close(); throw error; }

  function workspace(t) {
    if (!t.branch) return main;
    const path = join(store.dir, 'trees', t.id);
    ensure(isCheckout(main.root, path, t.branch), 'WORKTREE_MISSING',
      '作業ツリーかブランチが変更されました。履歴は引き続き参照できます。', 409);
    const protectedPaths = [];
    if (envFile) {
      const files = new Set([resolve(envFile)]);
      try { files.add(realpathSync(envFile)); } catch { /* not created yet */ }
      for (const file of files) {
        if (inside(main.root, file)) protectedPaths.push(join(path, relative(main.root, file)));
      }
    }
    return openWorkspace(path, { envFile, profile, protectedPaths });
  }

  function create(t, input) {
    ensure(allowedText(t.title));
    if (match && !t.match && !t.source) t.match = match;
    if (input.isolated) {
      const head = main.status()?.head;
      ensure(head && head === input.head, 'HEAD_CHANGED', 'Git の HEAD をもう一度確認してください。', 409);
      t.branch = 'ade/' + t.id.slice(0, 12);
      save(t, () => checkout(main.root, store.dir, t.id, head, t.branch));
    } else save(t);
    return { id: t.id };
  }

  function snapshot(id, withGit = false) {
    const threads = store.list();
    const thread = store.read(id ?? threads.find(t => !t.archived)?.id ?? threads[0]?.id);
    const { changes: diffs, running, ...rest } = thread;
    const active = jobs.get(thread.id)?.view;
    const view = { ...rest, changes: diffs.map(summarize), running: active ?? null };
    let git, rootPath;
    if (withGit) {
      try {
        const work = workspace(thread);
        rootPath = work.root;
        git = work.status();
      } catch { git = null; rootPath = null; }
    }
    return { cursor, threads, thread: view, git, rootPath };
  }

  function running(t, label, start) {
    ensure(jobs.size < 3, 'BUSY', '同時に実行できるのは3件です。実行中の処理が終わるまでお待ちください。', 409);
    const controller = new AbortController();
    const view = { id: randomUUID(), at: Date.now(), label, text: '', steps: [] };
    t.running = view.id;
    ensure(Buffer.byteLength(JSON.stringify(t)) < 6 * 1024 * 1024, 'THREAD_FULL', '新しいスレッドに切り替えてください。');
    const job = { controller, view };
    jobs.set(t.id, job);
    try { save(t); } catch (error) { jobs.delete(t.id); throw error; }
    function progress(label, detail = '') {
      if (controller.signal.aborted) return;
      view.steps.push({ label, detail, at: Date.now() });
      publish();
    }
    const drafts = new Map();
    const onText = text => {
      if (!controller.signal.aborted) { view.text = text; publish(); }
    };
    const onUsage = usage => { view.usage = usage; publish(); };
    function propose(draft) {
      controller.signal.throwIfAborted();
      ensure(drafts.size < 3 || drafts.has(draft.path), 'TOO_MANY_FILES', '変更案は1回につき3ファイルまでです。');
      drafts.set(draft.path, draft);
    }
    job.done = (async () => {
      // Return an operation ID before any network request or engine starts.
      await new Promise(resolve => setImmediate(resolve));
      let response;
      try {
        controller.signal.throwIfAborted();
        const result = await start({ signal: controller.signal, onText, onUsage, progress, propose });
        controller.signal.throwIfAborted();
        const pending = [...drafts.values()];
        response = message('assistant', result.text, { ...result, proposals: pending.map(c => c.id) });
        t.changes.push(...pending);
      } catch (error) {
        response = message('system', controller.signal.aborted ? '実行を停止しました。' : messageFor(error),
          { failed: true, stopped: controller.signal.aborted, usage: view.usage, model: view.label });
      }
      response.steps = view.steps;
      response.elapsed = Date.now() - view.at;
      t.messages.push(response);
      delete t.running;
      jobs.delete(t.id);
      try { save(t); }
      catch {
        // A large model response or a full disk must not advertise changes
        // that were never persisted. Leave the committed user turn intact.
        const original = store.read(t.id);
        delete original.running;
        original.messages.push(message('system', '実行結果の保存に失敗しました。変更案は反映していません。', { failed: true }));
        save(original);
      }
    })();
    job.done.catch(() => publish());
    return { runId: view.id };
  }

  function submit(t, input) {
    const prompt = input.prompt;
    ensure(allowedText(prompt) && prompt.trim() && Buffer.byteLength(prompt) <= 16384,
      'BAD_PROMPT', 'キーを含まない16 KiB以内のメッセージを入力してください。');
    const provider = byId(models, input.model);
    const mode = input.mode;
    ensure(['ask', 'read', 'propose'].includes(mode));
    ensure(!input.skill || Object.hasOwn(skillNames, input.skill));
    const text = prompt.trim();
    const isCommand = text.startsWith('/');
    const isLocal = provider.id === 'local' || isCommand;
    const studioSha = input.studioConsent;
    if (studioSha !== undefined) {
      ensure(!isLocal && studio.status().enabled && t.studio && typeof studioSha === 'string'
        && digest(t.studio.summary) === studioSha && studioSha === t.studio.sha,
        'STUDIO_CONSENT', '送信する試合集計を確認し直してください。', 409);
    }
    if (t.title === '新しいスレッド') t.title = text.replace(/\s+/g, ' ').slice(0, 44);
    const files = input.attachments ?? [];
    ensure(Array.isArray(files) && files.length <= 4 && (!isLocal || !files.length), 'ATTACHMENTS',
      '添付は Pi への質問で4件まで指定できます。');
    t.mode = mode;
    t.model = provider.id;
    if (text.startsWith('/note ')) {
      t.messages.push(message('note', text.slice(6).trim()));
      save(t);
      return {};
    }
    const work = workspace(t);
    ensure(isLocal || (key && !offline), 'NO_KEY', 'Pi 用のキーを設定してください。ローカル操作はキーなしで使えます。');
    const attachments = files.map(item => {
      const file = work.read(item.path);
      ensure(file.sha === item.sha, 'STALE_FILE', '添付ファイルが変更されました。もう一度選択してください。', 409);
      return file;
    });
    ensure(attachments.reduce((n, a) => n + Buffer.byteLength(a.text), 0) <= 64000, 'TOO_LARGE', '添付の合計は64 KBまでです。');
    const history = historyFor(t, studioSha);
    const user = message('user', text, { model: isLocal ? 'local' : provider.id, mode, skill: input.skill, studioSha,
      attachments: attachments.map(({ path, sha }) => ({ path, sha })) });
    t.messages.push(user);
    return running(t, isLocal ? 'ローカル処理' : provider.name, async context => {
      if (isLocal) return { ...localReply(text, { match: t.match, workspace: work, analysis, ...context }), via: 'local', parent: user.id };
      const { runPiTurn } = await import('./pi.mjs');
      const result = await runPiTurn({ ...context, key, model: provider.model, stage: provider.stage,
        studioEnabled: studio.status().enabled, studioSummary: studioSha ? t.studio.summary : undefined,
        skill: input.skill, prompt: text, history, workspace: work, attachments, mode, threadId: t.id,
        agentDir: store.dir, fetchModel });
      return { ...result, via: 'pi', model: provider.name, parent: user.id };
    });
  }

  function update(t, op, input) {
    let beforeCommit;
    if (op === 'rename') {
      t.title = line(input.title);
      ensure(allowedText(t.title));
    } else if (op === 'pin') t.pinned = !t.pinned;
    else if (op === 'archive') t.archived = !t.archived;
    else if (op === 'match') {
      const file = workspace(t).read(input.path);
      ensure(file.sha === input.sha, 'STALE_FILE', 'ファイルが更新されました。開き直してください。', 409);
      t.match = matchForFile(file);
      t.messages.push(message('system', t.match.team + ' と ' + t.match.opponent + ' のシュート記録を読み込みました。'));
    } else if (op === 'draft' || op === 'reportDraft') {
      let { path, text, sha } = input;
      const work = workspace(t);
      if (op === 'reportDraft') {
        ensure(t.match, 'NO_MATCH');
        const m = byId(t.messages, input.message);
        ensure(m.kind === 'shots' && digest(JSON.stringify(t.match)) === m.matchHash, 'STALE_MATCH', '再集計してください。');
        path = 'match-' + m.id.slice(0, 8) + '.md';
        sha = null;
        text = '# ' + t.match.team + ' vs ' + t.match.opponent + (t.match.sample ? '（サンプル）' : '') + '\n\n' + m.text
          + '\n\n---\n\n集計元　tactixcore-shots/v1（正規化後の SHA-256）\n\n' + m.matchHash + '\n';
      }
      const c = work.draft(path, text, sha);
      t.changes.push(c);
      t.messages.push(message('system', '変更案を作成しました。', { proposals: [c.id] }));
    } else if (['approve', 'reject', 'undo'].includes(op)) {
      const change = byId(t.changes, input.change);
      ensure(change.status === (op === 'undo' ? 'applied' : 'pending'), 'ALREADY_REVIEWED', 'すでに処理済みです。', 409);
      if (op !== 'reject') beforeCommit = () => workspace(t).apply(change, op === 'undo');
      change.status = ({ approve: 'applied', reject: 'rejected', undo: 'reverted' })[op];
      t.messages.push(message('system', change.path + ({ approve: ' を反映しました。', reject: ' の提案を却下しました。', undo: ' の反映を戻しました。' })[op]));
    } else if (op === 'plan') {
      const plan = analysis.plan(input.spec);
      t.messages.push(message('assistant', skillNames[plan.spec.skill] + ' の実行計画', { plan, via: 'local' }));
    } else ensure(false, 'UNKNOWN_ACTION');
    save(t, beforeCommit);
    if (op === 'archive' && t.archived && !store.list().some(x => !x.archived)) save(newThread());
  }

  async function dispatch(op, input = {}) {
    ensure(!closed, 'CLOSED', 'ADE は終了しています。', 503);
    if (op === 'studio') return studio.query(input);
    if (op === 'studioStart') {
      ensure(input.confirm === true, 'STUDIO_CONFIRM', '端末に保存する集計を確認してください。');
      const brief = studio.consume(input.ticket);
      const next = newThread('dev ・ ' + brief.games.length + '試合の分析');
      next.studio = brief;
      if (key && !offline) next.model = 'auto';
      next.messages.push(message('assistant', brief.summary, { via: 'local', kind: 'studio', model: 'dev 集計' }));
      // Do not inherit --match data, demo shots, file permissions or Pi history.
      return { id: save(next).id };
    }
    if (op === 'init') return {
      ...snapshot(input.id ?? (match && !store.list().find(t => t.id === startingThread)?.archived ? startingThread : undefined), true),
      version: pkg.version, project: basename(main.root), playground: basename(field),
      studio: { ...studio.status(), landing: !offline && (options.studio === 'dev' || (!options.studio && !match)) },
      demo, offline, testsEnabled, providerAvailable: !!key && !offline, models, skills: skillNames
    };
    if (op === 'state') {
      if (!input.git && Number.isSafeInteger(input.revision)) {
        const threads = store.list();
        if (threads.some(t => t.id === input.id && t.revision === input.revision)) {
          return { cursor, threads, running: jobs.get(input.id)?.view ?? null, unchanged: true };
        }
      }
      return snapshot(input.id, input.git === true);
    }
    if (op === 'doctor') return analysis.diagnose();
    if (op === 'reviews' || op === 'review') {
      try {
        if (op === 'reviews') return reviewCandidates(field);
        const { summary, before, after } = reviewCandidates(field, input.candidate ?? null);
        return { summary, parts: changes(before, after) };
      } catch { ensure(false, 'INVALID_REVIEW', '候補と現在の Skill を照合できません。保存した候補を確認してください。', 409); }
    }
    if (op === 'main') return { head: main.status()?.head };
    if (op === 'create') return create(input.sample ? sampleThread(matchData(example), true) : newThread(input.title), input);
    const t = store.read(input.id);
    switch (op) {
      case 'list': return workspace(t).list(input.path);
      case 'browse': return workspace(t).browse(input.path, input.filter, input.offset);
      case 'file': return workspace(t).read(input.path);
      case 'git': return workspace(t).status();
      case 'gitDiff': return workspace(t).gitDiff(input.path);
      case 'diff': {
        const c = byId(t.changes, input.change);
        return { ...summarize(c), parts: changes(c.before, c.after) };
      }
      case 'report': {
        const m = byId(t.messages, input.message);
        ensure(m.report, 'NO_REPORT');
        return analysis.preview(m.report, input.part);
      }
      case 'stop': {
        const job = jobs.get(t.id);
        ensure(job && job.view.id === input.runId, 'RUN_FINISHED', 'この実行は終了しました。', 409);
        job.controller.abort();
        return {};
      }
    }
    ensure(t.revision === input.revision, 'STALE_THREAD', 'スレッドが更新されました。もう一度確認してください。', 409);
    if (op === 'fork') {
      const next = newThread((t.title.slice(0, 112) + ' の分岐'));
      const last = byId(t.messages, input.message);
      next.messages = t.messages.slice(0, t.messages.indexOf(last) + 1).map(({ proposals, plan, usage, ...m }) => m);
      next.model = t.model;
      next.match = t.match;
      next.source = t.id;
      return create(next, input);
    }
    ensure(!jobs.has(t.id), 'RUNNING', 'このスレッドは実行中です。', 409);
    ensure(!t.archived || op === 'archive', 'ARCHIVED', '復元してから操作してください。');
    if (op === 'send') return submit(t, input);
    if (op === 'syntax') {
      const work = workspace(t);
      let file;
      if (input.change) {
        const change = byId(t.changes, input.change);
        ensure(change.status === 'pending', 'ALREADY_REVIEWED', '確認待ちの提案を選んでください。', 409);
        file = { path: change.path, text: change.after };
      } else {
        file = work.read(input.path);
        ensure(file.sha === input.sha, 'STALE_FILE', 'ファイルを開き直してください。', 409);
      }
      return running(t, '構文チェック', context => checkFile(file, { ...context, root: work.root }));
    }
    if (op === 'test') {
      ensure(testsEnabled && input.confirm === true, 'TEST_DISABLED', 'テストの起動を許可していません。', 403);
      const work = workspace(t);
      return running(t, 'node --test', context => checkProject(work.root, context));
    }
    if (op === 'execute') {
      ensure(!offline, 'OFFLINE', 'オフラインでは外部の分析を起動できません。', 403);
      const m = byId(t.messages, input.message);
      ensure(m.plan && !m.started && m.plan.fields.plan_sha256 === input.sha, 'INVALID_PLAN', '実行する計画を再確認してください。', 409);
      m.started = true;
      return running(t, skillNames[m.plan.spec.skill], async ({ signal, progress }) => {
        progress('実行計画を再照合');
        const report = await analysis.execute(m.plan, signal);
        progress('成果物と根拠を照合', report.run_sha256.slice(0, 12));
        return { via: 'local', text: '分析を完了し、レポートと根拠を照合しました。', report };
      });
    }
    update(t, op, input);
    return {};
  }

  async function close() {
    closed = true;
    studio.close();
    publish();
    for (const job of jobs.values()) job.controller.abort();
    await Promise.allSettled([...jobs.values()].map(job => job.done));
    store.close();
  }
  return {
    dispatch,
    media: studio.range,
    get cursor() { return cursor; },
    onChange(callback) {
      signal.once('update', callback);
      return () => signal.off('update', callback);
    },
    close: () => closing ??= close()
  };
}
