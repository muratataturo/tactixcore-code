import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import pkg from '../../package.json' with { type: 'json' };
import { digest } from '../analysis-plan.mjs';
import { loadVideoSkillRegistry } from '../video-skills.mjs';
import { loadSportProfileRegistry } from '../sport-profiles.mjs';
import { reviewCandidates } from '../improve.mjs';
import { openStore, newThread, message } from './store.mjs';
import { openWorkspace, checkout, changes, allowedText, isCheckout, inspectWorktree, removeWorktree } from './workspace.mjs';
import { analysisService } from './analysis.mjs';
import { ensure, messageFor, line } from './errors.mjs';
import { example, matchData } from './match.mjs';
import { localReply, matchAnswer, skillNames } from './local.mjs';
import { models, thinkingLevels, THINKING_LEVEL_IDS, isVertexModel, defaultAiModelId } from './models.mjs';
import { detectVertexAuth, publicVertexStatus } from './vertex-auth.mjs';
import { detectExternalAgents, handoffCommand } from './agents.mjs';
import { pipelines } from './pipelines.mjs';
import { normalizeSearchText, countLines } from './text.mjs';
import { studioService } from './studio.mjs';
import { checkFile, checkProject } from './checks.mjs';
import { commandPresets, runTerminalCommand, createProcessManager } from './terminal.mjs';
import { fetchBranchPrStatus } from './pr.mjs';
import { createGcsPublisher } from './gcs-publish.mjs';

// Idle-evicting diff stats cache (matching Orca #63841 SettledDiffCache).
const MAX_ALL_DIFFS_BYTES = 2 * 1024 * 1024;
const EMPTY_QUEUE = Object.freeze([]);
const diffStatsCache = new Map();
const DIFF_CACHE_IDLE_MS = 10 * 60_000;
let diffEvictTimer;
function touchDiffCache(key, stats) {
  // Delete before set so JS Map insertion order reflects true LRU recency.
  diffStatsCache.delete(key);
  diffStatsCache.set(key, { stats, at: Date.now() });
  if (diffStatsCache.size > 256) {
    const oldest = diffStatsCache.keys().next().value;
    diffStatsCache.delete(oldest);
  }
  if (!diffEvictTimer) {
    diffEvictTimer = setInterval(() => {
      const cutoff = Date.now() - DIFF_CACHE_IDLE_MS;
      for (const [k, v] of diffStatsCache) {
        if (v.at < cutoff) diffStatsCache.delete(k);
      }
      if (!diffStatsCache.size) {
        clearInterval(diffEvictTimer);
        diffEvictTimer = undefined;
      }
    }, DIFF_CACHE_IDLE_MS);
    diffEvictTimer.unref?.();
  }
}

function summarize(change) {
  const { before, after, ...summary } = change;
  const key = change.id;
  let stats = diffStatsCache.get(key)?.stats;
  if (!stats) {
    let added = 0, removed = 0;
    for (const p of changes(before, after)) {
      const n = countLines(p.text);
      if (p.kind === 'add') added += n;
      else if (p.kind === 'remove') removed += n;
    }
    stats = { added, removed };
  }
  touchDiffCache(key, stats);
  return { ...summary, created: before === null, ...stats };
}

function historyFor(thread, studioSha) {
  const questions = new Map();
  const msgs = thread.messages;
  for (let i = 0; i < msgs.length; i++) if (msgs[i].role === 'user') questions.set(msgs[i].id, msgs[i]);
  const out = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.via !== 'pi' || m.failed) continue;
    const q = questions.get(m.parent);
    if (q && q.studioSha === studioSha) out.push({ at: m.at, question: q.text, answer: m.text });
  }
  return out;
}

function byId(items, id) {
  const selected = items.find(item => item.id === id);
  ensure(selected, 'MISSING_ITEM', '選択した項目が見つかりません。', 404);
  return selected;
}

function matchForFile(file, registry) {
  try { return matchData(JSON.parse(file.text), registry ? { registry } : undefined); }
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
  const getVertexAuth = () => detectVertexAuth(env, {
    offline, projectOverride: options.vertexProject, locationOverride: options.vertexLocation
  });
  const isProviderAvailable = (vertex = getVertexAuth()) => !offline && (Boolean(key) || vertex.available);
  ensure([undefined, 'dev', 'off'].includes(options.studio));
  const testsEnabled = !offline && options.allowTests === true;
  const analysis = analysisService(field, env, {
    keyAvailable: !!key && !offline, offline, start: analysisStart,
    vertexProject: options.vertexProject, vertexLocation: options.vertexLocation,
    studioCacheDir: join(profile, 'studio-cache')
  });
  const getSportRegistry = () => loadSportProfileRegistry({ playgroundRoot: field });
  const match = matchPath ? matchForFile(main.read(matchPath), getSportRegistry()) : demo ? matchData(example) : null;
  const inside = (base, path) => {
    const rel = relative(base, path);
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
  };
  ensure(profile && !inside(resolve(profile), main.root), 'PROFILE', '保存用プロファイルを作業領域には指定できません。');
  const externalAgents = detectExternalAgents({ env, offline, demo });
  const relatedRepos = (() => {
    if (demo) return [];
    const parentDir = dirname(main.root);
    const selfName = basename(main.root);
    const known = ['tactixcore-code', 'tactixcore-harness', 'soccer-harnessrouter'];
    const found = [];
    for (const name of known) {
      if (name === selfName) continue;
      try {
        const full = realpathSync(join(parentDir, name));
        if (statSync(full).isDirectory()) {
          found.push({ name, workspace: openWorkspace(full, { envFile, profile }) });
        }
      } catch { /* sibling not present */ }
    }
    return found;
  })();
  const studio = studioService(profile, { enabled: !offline && options.studio !== 'off',
    transport: options.fetchStudio, opener: options.openStudioBrowser });
  const store = openStore(profile, main.root, field);
  const jobs = new Map();
  const queues = new Map();
  const studioThreadTargets = new Map();
  const getVideoRegistry = () => loadVideoSkillRegistry({ playgroundRoot: field });
  const skillLabel = id => getVideoRegistry().byId.get(id)?.label ?? skillNames[id] ?? id;

  function buildStudioVideoPlan(targetKey, opts = {}) {
    ensure(!offline, 'OFFLINE', 'オフラインでは動画分析を起動できません。', 403);
    const auth = getVertexAuth();
    ensure(auth.available, 'NO_VERTEX_AUTH', auth.reason || 'Vertex AI の認証を設定してください（gcloud auth application-default login）。');
    const registry = getVideoRegistry();
    const info = studio.describeTarget(targetKey);
    const skillObj = registry.byId.get(opts.skill) ?? registry.defaultSkillForKind(info.gameKind);
    const skill = skillObj.id;
    const model = ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'].includes(opts.model)
      ? opts.model : 'gemini-4-neon';
    const thinkingLevel = ['low', 'medium', 'high'].includes(opts.thinkingLevel) ? opts.thinkingLevel : 'medium';
    const maxClips = opts.maxClips !== undefined
      ? Math.max(4, Math.min(40, Math.round(Number(opts.maxClips) || 18))) : 18;
    const useAnnotations = typeof opts.useAnnotations === 'boolean' ? opts.useAnnotations : true;
    const cleanOpt = (v, max) => (typeof v === 'string' && v.trim() && allowedText(v.trim())) ? v.trim().slice(0, max) : undefined;
    const cleanId = (v, fallback) => (typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(v.trim())) ? v.trim() : fallback;
    const teamName = cleanOpt(opts.teamName, 80) ?? info.teamName;
    const ownKit = cleanOpt(opts.ownKit, 120);
    const opponentName = cleanOpt(opts.opponentName, 80);
    const opponentKit = cleanOpt(opts.opponentKit, 120);
    const playerName = cleanOpt(opts.playerName, 80);
    const playerKit = cleanOpt(opts.playerKit, 120);
    const opponent = skillObj.mode === 'opponent' ? cleanId(opts.opponent, 'opponent') : undefined;
    const player = skillObj.mode === 'player' ? cleanId(opts.player, 'player') : undefined;
    const spec = {
      skill,
      team: info.teamId,
      game: info.gameId,
      ...(opponent ? { opponent } : {}),
      ...(player ? { player } : {}),
      videos: [info.videoName],
      runner: 'vertex',
      allowVertexMedia: true,
      model,
      thinkingLevel,
      maxClips,
      useAnnotations,
      teamName,
      ...(ownKit ? { ownKit } : {}),
      ...(opponentName ? { opponentName } : {}),
      ...(opponentKit ? { opponentKit } : {}),
      ...(playerName ? { playerName } : {}),
      ...(playerKit ? { playerKit } : {})
    };
    const planSha = digest(JSON.stringify({
      schema: 'studio-video-review/v3',
      skill,
      team_id: info.teamId,
      game_id: info.gameId,
      opponent: opponent ?? null,
      player: player ?? null,
      video_name: info.videoName,
      video_bytes: info.videoBytes,
      target_key: targetKey,
      runner: 'vertex',
      model,
      thinkingLevel,
      maxClips,
      useAnnotations,
      teamName,
      ownKit: ownKit ?? null,
      opponentName: opponentName ?? null,
      opponentKit: opponentKit ?? null,
      playerName: playerName ?? null,
      playerKit: playerKit ?? null,
      code_version: pkg.version
    }));
    return {
      studioTarget: targetKey,
      spec,
      fields: {
        team_id: info.teamId,
        game_ids: [info.gameId],
        ...(opponent ? { opponent_id: opponent } : {}),
        ...(player ? { player_id: player } : {}),
        coverage: `vertex-${model}-${thinkingLevel}`,
        code_version: pkg.version,
        plan_sha256: planSha
      }
    };
  }
  const signal = new EventEmitter();
  signal.setMaxListeners(40);
  let cursor = 0;
  let closed = false;
  let closing;

  function publish() { signal.emit('update', ++cursor); }
  const procManager = createProcessManager(() => publish());
  const gcsPublisher = createGcsPublisher({ root: field, env, offline, demo });
  const reportHandles = new Map();
  const REPORT_HANDLE_TTL_MS = 2 * 60 * 60_000;
  function issueReportHandle(engineDir, interactive, bundleDigest) {
    const now = Date.now();
    for (const [k, v] of reportHandles) {
      if (now - v.at > REPORT_HANDLE_TTL_MS) reportHandles.delete(k);
    }
    if (reportHandles.size >= 32) reportHandles.delete(reportHandles.keys().next().value);
    const handle = randomBytes(32).toString('base64url');
    reportHandles.set(handle, { engineDir, at: now, interactive, bundleDigest });
    return handle;
  }
  function activeReportHandle(handle) {
    const entry = reportHandles.get(handle);
    if (!entry) return null;
    if (Date.now() - entry.at > REPORT_HANDLE_TTL_MS) { reportHandles.delete(handle); return null; }
    return entry;
  }
  function resolveReportArtifact(handle, relPath) {
    const entry = activeReportHandle(handle);
    if (!entry) return null;
    if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/') || relPath.includes('\0') || relPath.includes('\\')) return null;
    let decoded;
    try { decoded = decodeURIComponent(relPath); } catch { return null; }
    if (!decoded || decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').some(seg => seg === '..' || seg === '.')) return null;
    const target = resolve(entry.engineDir, decoded);
    let realTarget;
    let realRoot;
    try {
      realTarget = realpathSync(target);
      realRoot = realpathSync(entry.engineDir);
    } catch { return null; }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) return null;
    const st = statSync(realTarget);
    if (!st.isFile()) return null;
    return { path: realTarget, size: st.size, interactive: entry.interactive };
  }
  function save(t, beforeCommit) {
    if (t.match) t.matchKey = digest(JSON.stringify(t.match));
    let pending = 0;
    for (let i = 0; i < t.changes.length; i++) if (t.changes[i].status === 'pending') pending++;
    t.pending = pending;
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

  function baseWorkspace(repoName) {
    if (!repoName) return main;
    const found = relatedRepos.find(r => r.name === repoName);
    ensure(found, 'UNKNOWN_REPO', '指定したプロジェクトが見つかりません。', 404);
    return found.workspace;
  }

  function workspace(t) {
    const base = baseWorkspace(t.repo);
    if (!t.branch) return base;
    const path = join(store.dir, 'trees', t.id);
    ensure(isCheckout(base.root, path, t.branch), 'WORKTREE_MISSING',
      '作業ツリーかブランチが変更されました。履歴は引き続き参照できます。', 409);
    const protectedPaths = [];
    if (envFile) {
      const files = new Set([resolve(envFile)]);
      try { files.add(realpathSync(envFile)); } catch { /* not created yet */ }
      for (const file of files) {
        if (inside(base.root, file)) protectedPaths.push(join(path, relative(base.root, file)));
      }
    }
    return openWorkspace(path, { envFile, profile, protectedPaths });
  }

  function create(t, input) {
    ensure(allowedText(t.title));
    if (input.repo) {
      baseWorkspace(input.repo);
      t.repo = input.repo;
    }
    const base = baseWorkspace(t.repo);
    if (match && !t.match && !t.source && !t.repo) t.match = match;
    if (input.isolated) {
      const head = base.status()?.head;
      ensure(head && head === input.head, 'HEAD_CHANGED', 'Git の HEAD をもう一度確認してください。', 409);
      t.branch = 'ade/' + t.id.slice(0, 12);
      save(t, () => checkout(base.root, store.dir, t.id, head, t.branch));
    } else save(t);
    return { id: t.id };
  }

  const queueView = id => {
    const q = queues.get(id);
    if (!q?.length) return EMPTY_QUEUE;
    return q.map(({ id, prompt, model, mode, steer }) => ({ id, prompt, model, mode, steer: !!steer }));
  };

  function snapshot(id, withGit = false) {
    const threads = store.list();
    const thread = store.read(id ?? threads.find(t => !t.archived)?.id ?? threads[0]?.id);
    const { changes: diffs, running, ...rest } = thread;
    const active = jobs.get(thread.id)?.view;
    const queue = queueView(thread.id);
    const bytes = Buffer.byteLength(JSON.stringify(thread));
    const limit = 8 * 1024 * 1024;
    const storage = { bytes, limit, pct: Math.min(100, Math.round((bytes / limit) * 100)) };
    const view = { ...rest, changes: diffs.map(summarize), running: active ?? null, queue, procs: procManager.list(thread.id), storage };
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
    const job = { controller, view, steers: [], steerListeners: new Set() };
    jobs.set(t.id, job);
    try { save(t); } catch (error) { jobs.delete(t.id); throw error; }
    function progress(label, detail = '') {
      if (controller.signal.aborted) return;
      view.steps.push({ label, detail, at: Date.now() });
      publish();
    }
    const consumeSteers = () => job.steers.splice(0, job.steers.length);
    const onSteer = fn => {
      job.steerListeners.add(fn);
      return () => job.steerListeners.delete(fn);
    };
        const drafts = new Map();
        let proposedPlan = null;
        const onPlan = planRecord => { proposedPlan = planRecord; };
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
      let succeeded = false;
      try {
        controller.signal.throwIfAborted();
        const result = await start({ signal: controller.signal, onText, onUsage, progress, propose, onPlan, consumeSteers, onSteer });
        controller.signal.throwIfAborted();
        const pending = [...drafts.values()];
        response = message('assistant', result.text, { ...result, proposals: pending.map(c => c.id), ...(proposedPlan ? { plan: proposedPlan } : {}) });
        t.changes.push(...pending);
        succeeded = true;
      } catch (error) {
        // Keep already-streamed safe partial output readable when the user stops a turn mid-stream
        // (hermes-agent #173288), while keeping failed/truncated responses strictly empty per contract.
        const partial = controller.signal.aborted && typeof view.text === 'string' && view.text.trim() && allowedText(view.text)
          ? view.text.trim().slice(0, 16000)
          : '';
        response = message('system', controller.signal.aborted ? '実行を停止しました。' : messageFor(error),
          {
            failed: true,
            stopped: controller.signal.aborted,
            usage: view.usage,
            model: view.label,
            ...(partial ? { partialText: partial } : {})
          });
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
        return;
      }
      if (succeeded && !closed) {
        const q = queues.get(t.id);
        if (q?.length) {
          const next = q.shift();
          if (!q.length) queues.delete(t.id);
          try {
            const fresh = store.read(t.id);
            if (!fresh.archived) submit(fresh, next);
          } catch (error) {
            // Surface permanent queue refusals instead of dropping silently (hermes-agent #173349).
            try {
              const fresh = store.read(t.id);
              if (['NO_KEY', 'NO_VERTEX_AUTH', 'OFFLINE'].includes(error?.code)) queues.delete(t.id);
              fresh.messages.push(message('system',
                'キュー内の指示を実行できませんでした: ' + messageFor(error), { failed: true }));
              save(fresh);
            } catch { publish(); }
          }
        }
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
    const thinkingLevel = input.thinkingLevel ?? 'auto';
    ensure(typeof thinkingLevel === 'string' && THINKING_LEVEL_IDS.has(thinkingLevel), 'BAD_THINKING', '推論レベルの指定を確認してください。');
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
    t.thinkingLevel = thinkingLevel;
    if (text.startsWith('/note ')) {
      t.messages.push(message('note', text.slice(6).trim()));
      save(t);
      return {};
    }
    if (text.startsWith('/todo ')) {
      const taskText = text.slice(6).trim();
      ensure(taskText && taskText.length <= 200 && allowedText(taskText), 'BAD_TASK', 'タスクの内容を確認してください。');
      t.tasks = Array.isArray(t.tasks) ? t.tasks : [];
      ensure(t.tasks.length < 30, 'TASK_LIMIT', 'タスクは30件まで登録できます。');
      t.tasks.push({ id: randomUUID(), text: taskText, done: false, at: Date.now() });
      save(t);
      return {};
    }
    if (text === '/compact') {
      const keep = 4;
      const lastMsg = t.messages.at(-1);
      // Skip duplicate compaction when already at a compact boundary (t3code #62563).
      if (lastMsg?.kind === 'compact' || t.messages.length <= keep + 1) {
        t.messages.push(message('system', '圧縮できるほど古い履歴がありません（直近のやり取りを保持しています）。'));
        save(t);
        return {};
      }
      const beforeBytes = Buffer.byteLength(JSON.stringify(t.messages));
      const older = t.messages.slice(0, -keep);
      const recent = t.messages.slice(-keep);
      const userLines = [];
      const preserved = [];
      for (let i = 0; i < older.length; i++) {
        const m = older[i];
        if (m.role === 'user') userLines.push('・' + m.text.replace(/\s+/g, ' ').slice(0, 80));
        // Preserve verified reports, Studio snapshots, and unexecuted/pending plan cards across /compact (hermes-agent #174158).
        if (m.report || m.kind === 'studio' || (m.plan && !m.started && !m.done)) preserved.push(m);
      }
      const compactNote = message('system', 'placeholder', { kind: 'compact' });
      const candidate = [...preserved, compactNote, ...recent];
      // Prevent ineffective compaction loops (hermes-agent #173036).
      const draftBytes = Buffer.byteLength(JSON.stringify(candidate));
      if (older.length <= preserved.length || draftBytes >= beforeBytes) {
        t.messages.push(message('system', 'これ以上圧縮できる履歴がありません。'));
        save(t);
        return {};
      }
      const fmt = n => n < 1024 ? Math.round(n).toLocaleString('ja-JP') + ' B' : (n / 1024).toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' KiB';
      const removedCount = older.length - preserved.length;
      const summary = [
        '過去のやり取り ' + removedCount + ' 件を圧縮しました（' + fmt(beforeBytes) + ' → ' + fmt(draftBytes) + ' / −'
          + Math.max(1, Math.round(((beforeBytes - draftBytes) / beforeBytes) * 100)) + '%）。',
        userLines.length ? '主な依頼:\n' + userLines.slice(-8).join('\n') : ''
      ].filter(Boolean).join('\n');
      compactNote.text = summary;
      compactNote.compacted = { beforeBytes, afterBytes: Buffer.byteLength(JSON.stringify(candidate)), removedCount };
      t.messages = candidate;
      // Release settled diff stats entries for non-pending changes on compaction (hermes-agent #173056).
      for (const ch of t.changes) {
        if (ch.status !== 'pending') diffStatsCache.delete(ch.id);
      }
      save(t);
      return {};
    }
    const work = workspace(t);
    const vertex = isVertexModel(provider);
    const vertexAuth = vertex ? getVertexAuth() : null;
    if (vertex) {
      ensure(isLocal || (vertexAuth.available && !offline), 'NO_VERTEX_AUTH',
        vertexAuth.reason || 'Vertex AI の認証を設定してください（gcloud auth application-default login）。');
    } else {
      ensure(isLocal || (key && !offline), 'NO_KEY', 'Pi 用のキーを設定してください。ローカル操作はキーなしで使えます。');
    }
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
    if (!isCommand && t.studio && getVideoRegistry().matchesVideoRequest(text)) {
      const activeVertex = vertexAuth ?? getVertexAuth();
      const boundKeys = studioThreadTargets.get(t.id);
      if (boundKeys?.length && !offline && activeVertex.available) {
        let plan;
        try {
          const info = studio.describeTarget(boundKeys[0]);
          const chosenSkill = getVideoRegistry().detectSkill(text, info.gameKind);
          plan = buildStudioVideoPlan(boundKeys[0], { skill: chosenSkill });
        } catch (error) {
          t.messages.push(message('assistant', error instanceof AdeError ? error.message
            : '選択中の試合情報を再取得してください。チームパネル（/dev）から「動画から分析」を実行できます。', { via: 'local' }));
          save(t);
          return {};
        }
        t.messages.push(message('assistant',
          '選択中の試合の動画から **' + skillLabel(plan.spec.skill) + '**（Vertex AI）の承認カードを作成しました。カードの **分析を実行** を押すと、`dev` から動画をローカルキャッシュ（`studio-cache`）へ取得してレポート生成を開始します（この時点ではダウンロード・外部送信・課金は発生しません）。',
          { plan, via: 'local', model: 'dev 動画分析' }));
        save(t);
        return {};
      }
      if (!offline && !activeVertex.available) {
        t.messages.push(message('assistant',
          'Vertex AI の認証が見つかりません。`gcloud auth application-default login` で認証してから再試行してください。',
          { via: 'local' }));
        save(t);
        return {};
      }
      if (!boundKeys?.length) {
        t.messages.push(message('assistant',
          'このスレッドには現在 `dev` の動画取得セッションが紐づいていません（再起動・ログアウト後や映像未登録の試合）。チームパネル（/dev）で試合を選び直し、**「動画から自チーム分析」** を押してください。',
          { via: 'local' }));
        save(t);
        return {};
      }
    }
    return running(t, isLocal ? 'ローカル処理' : provider.name, async context => {
      if (isLocal) return { ...localReply(text, { match: t.match, workspace: work, analysis, ...context }), via: 'local', parent: user.id };
      const { runPiTurn } = await import('./pi.mjs');
      const result = await runPiTurn({ ...context, key, model: provider.model, providerKind: provider.provider,
        vertexAuth, env, stage: provider.stage,
        studioEnabled: studio.status().enabled, studioSummary: studioSha ? t.studio.summary : undefined,
        skill: input.skill, prompt: text, history, workspace: work, attachments, mode, thinkingLevel, threadId: t.id,
        agentDir: store.dir, fetchModel,
        planVideoReview: offline ? undefined : form => analysis.plan(form) });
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
      t.match = matchForFile(file, getSportRegistry());
      t.messages.push(message('system', t.match.team + ' と ' + t.match.opponent + ' の記録を読み込みました。'));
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
    } else if (op === 'approveHunks') {
      const change = byId(t.changes, input.change);
      ensure(change.status === 'pending', 'ALREADY_REVIEWED', 'すでに処理済みです。', 409);
      const selected = new Set(Array.isArray(input.indices) ? input.indices.filter(Number.isInteger) : []);
      const parts = changes(change.before, change.after);
      let partial = '';
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (p.kind === 'same') partial += p.text;
        else if (p.kind === 'add' && selected.has(i)) partial += p.text;
        else if (p.kind === 'remove' && !selected.has(i)) partial += p.text;
      }
      ensure(partial !== (change.before ?? ''), 'NO_CHANGES', '反映する変更箇所を1つ以上選んでください。');
      const updatedChange = { ...change, after: partial };
      beforeCommit = () => workspace(t).apply(updatedChange, false);
      change.after = partial;
      change.status = 'applied';
      diffStatsCache.delete(change.id);
      t.messages.push(message('system', change.path + ' の選択した変更箇所（' + selected.size + ' 件）を反映しました。'));
    } else if (op === 'approveAll' || op === 'rejectAll') {
      const pending = t.changes.filter(c => c.status === 'pending');
      ensure(pending.length > 0, 'ALREADY_REVIEWED', '確認待ちの変更案がありません。', 409);
      if (op === 'approveAll') {
        const work = workspace(t);
        beforeCommit = () => { for (const c of pending) work.apply(c, false); };
        for (const c of pending) c.status = 'applied';
        t.messages.push(message('system', pending.length + ' 件の変更案をすべて反映しました。'));
      } else {
        for (const c of pending) c.status = 'rejected';
        t.messages.push(message('system', pending.length + ' 件の変更案をすべて却下しました。'));
      }
    } else if (op === 'plan') {
      const plan = analysis.plan(input.spec);
      t.messages.push(message('assistant', skillLabel(plan.spec.skill) + ' の実行計画', { plan, via: 'local' }));
    } else if (op === 'note') {
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      ensure(text && allowedText(text) && Buffer.byteLength(text) <= 16384, 'BAD_NOTE', 'メモの内容を確認してください。');
      let annotation;
      if (input.annotation !== undefined) {
        ensure(typeof input.annotation === 'string'
          && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.annotation)
          && Buffer.byteLength(input.annotation) <= 700 * 1024,
        'BAD_ANNOTATION', '注釈画像の形式またはサイズを確認してください。');
        annotation = input.annotation;
      }
      t.messages.push(message('note', text, annotation ? { annotation } : {}));
    } else if (op === 'taskAdd') {
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      ensure(text && text.length <= 200 && allowedText(text), 'BAD_TASK', 'タスクの内容を確認してください。');
      t.tasks = Array.isArray(t.tasks) ? t.tasks : [];
      ensure(t.tasks.length < 30, 'TASK_LIMIT', 'タスクは30件まで登録できます。');
      t.tasks.push({ id: randomUUID(), text, done: false, at: Date.now() });
    } else if (op === 'taskToggle') {
      t.tasks = Array.isArray(t.tasks) ? t.tasks : [];
      const item = byId(t.tasks, input.taskId);
      item.done = !item.done;
    } else if (op === 'taskRemove') {
      t.tasks = Array.isArray(t.tasks) ? t.tasks.filter(item => item.id !== input.taskId) : [];
    } else ensure(false, 'UNKNOWN_ACTION');
    save(t, beforeCommit);
    if (op === 'archive' && t.archived && !store.list().some(x => !x.archived)) save(newThread());
  }

  async function dispatch(op, input = {}) {
    ensure(!closed, 'CLOSED', 'ADE は終了しています。', 503);
    if (op === 'studio') return studio.query(input);
    if (op === 'studioStart') {
      ensure(input.confirm === true, 'STUDIO_CONFIRM', '端末に保存する集計を確認してください。');
      const { brief, targetKeys } = studio.consumeWithTargets(input.ticket);
      const next = newThread('dev ・ ' + brief.games.length + '試合の分析');
      next.studio = brief;
      const defaultModel = defaultAiModelId({ openRouterAvailable: !!key && !offline, vertex: publicVertexStatus(getVertexAuth()) });
      if (defaultModel !== 'local') next.model = defaultModel;
      next.messages.push(message('assistant', brief.summary, { via: 'local', kind: 'studio', model: 'dev 集計' }));
      const saved = save(next);
      if (targetKeys.length) studioThreadTargets.set(saved.id, targetKeys);
      // Do not inherit --match data, demo shots, file permissions or Pi history.
      return { id: saved.id };
    }
    if (op === 'studioVideoPlan') {
      ensure(input.confirm === true, 'STUDIO_CONFIRM', '動画分析計画の作成を確認してください。');
      const targetKey = studio.targetKeyFor(input.team, input.game, input.video);
      const info = studio.describeTarget(targetKey);
      const plan = buildStudioVideoPlan(targetKey, {
        skill: input.skill,
        teamName: input.teamName,
        ownKit: input.ownKit,
        opponent: input.opponent,
        opponentName: input.opponentName,
        opponentKit: input.opponentKit,
        player: input.player,
        playerName: input.playerName,
        playerKit: input.playerKit,
        thinkingLevel: input.thinkingLevel,
        maxClips: input.maxClips,
        useAnnotations: input.useAnnotations
      });
      const labelName = skillLabel(plan.spec.skill);
      const next = newThread('dev ・ ' + info.gameName.slice(0, 24) + '（' + labelName + '）');
      const defaultModel = defaultAiModelId({ openRouterAvailable: !!key && !offline, vertex: publicVertexStatus(getVertexAuth()) });
      if (defaultModel !== 'local') next.model = defaultModel;
      next.messages.push(message('assistant',
        '選択中の試合の動画から **' + labelName + '**（Vertex AI）の承認カードを作成しました。カードの **分析を実行** を押すと、`dev` から動画をローカルキャッシュ（`studio-cache`）へ取得してレポート生成を開始します（この時点ではダウンロード・外部送信・課金は発生しません）。',
        { plan, via: 'local', model: 'dev 動画分析' }));
      const saved = save(next);
      studioThreadTargets.set(saved.id, [targetKey]);
      return { id: saved.id };
    }
    if (op === 'vertexStatus') {
      const vertex = publicVertexStatus(getVertexAuth());
      return { vertex, openRouterAvailable: !!key && !offline, providerAvailable: !offline && (Boolean(key) || vertex.available) };
    }
    if (op === 'init') {
      const vertex = publicVertexStatus(getVertexAuth());
      return {
        ...snapshot(input.id ?? (match && !store.list().find(t => t.id === startingThread)?.archived ? startingThread : undefined), true),
        version: pkg.version, project: basename(main.root), playground: basename(field),
        studio: { ...studio.status(), landing: !offline && (options.studio === 'dev' || (!options.studio && !match)) },
        demo, offline, testsEnabled,
        openRouterAvailable: !!key && !offline,
        vertex,
        providerAvailable: isProviderAvailable(vertex),
        models, thinkingLevels, skills: { ...skillNames, ...getVideoRegistry().skillNamesMap },
        videoSkills: getVideoRegistry().publicSkills,
        sportProfiles: getSportRegistry().publicProfiles,
        agents: externalAgents, pipelines, relatedRepos: relatedRepos.map(r => r.name), commandPresets
      };
    }
    if (op === 'state') {
      if (!input.git && Number.isSafeInteger(input.revision)) {
        const threads = store.list();
        if (threads.some(t => t.id === input.id && t.revision === input.revision)) {
          const queue = queueView(input.id);
          return { cursor, threads, running: jobs.get(input.id)?.view ?? null, queue, procs: procManager.list(input.id), unchanged: true };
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
    if (op === 'main') return { head: baseWorkspace(input.repo).status()?.head };
    if (op === 'create') return create(input.sample ? sampleThread(matchData(example), true) : newThread(input.title), input);
    const t = store.read(input.id);
    switch (op) {
      case 'list': return workspace(t).list(input.path);
      case 'browse': return workspace(t).browse(input.path, input.filter, input.offset);
      case 'mention': {
        const q = normalizeSearchText(input.query ?? '');
        const work = workspace(t);
        const results = [];
        const collect = (ws, repoName, dir = '', depth = 0) => {
          if (results.length >= 20 || depth > 2) return;
          let items;
          try { items = ws.list(dir); } catch { return; }
          for (const item of items) {
            if (results.length >= 20) break;
            if (item.directory) {
              if (!q || normalizeSearchText(item.path).includes(q) || depth < 1) collect(ws, repoName, item.path, depth + 1);
            } else {
              const fullLabel = repoName ? repoName + '/' + item.path : item.path;
              if (!q || normalizeSearchText(fullLabel).includes(q)) {
                results.push({ repo: repoName, path: item.path, label: fullLabel });
              }
            }
          }
        };
        collect(work, null);
        for (const sibling of relatedRepos) {
          if (results.length >= 20) break;
          collect(sibling.workspace, sibling.name);
        }
        return { items: results };
      }
      case 'file': return workspace(t).read(input.path);
      case 'git': return workspace(t).status();
      case 'prStatus': return fetchBranchPrStatus(workspace(t).root, { offline, demo, env });
      case 'allDiffs': {
        // Stop generating combined diffs once the byte budget is spent (t3code #62969).
        const requested = Number(input?.maxBytes);
        const budget = Number.isFinite(requested) && requested > 0
          ? Math.min(Math.floor(requested), MAX_ALL_DIFFS_BYTES)
          : MAX_ALL_DIFFS_BYTES;
        const pendingChanges = t.changes.filter(ch => ch.status === 'pending');
        const items = [];
        let spent = 0;
        let truncated = false;
        for (const c of pendingChanges) {
          if (spent >= budget) { truncated = true; break; }
          const parts = changes(c.before, c.after);
          let bytes = 0;
          for (const p of parts) bytes += Buffer.byteLength(p.text);
          if (items.length > 0 && spent + bytes > budget) { truncated = true; break; }
          items.push({ ...summarize(c), parts });
          spent += bytes;
        }
        return { items, truncated, omittedCount: pendingChanges.length - items.length };
      }
      case 'gitDiff': return workspace(t).gitDiff(input.path);
      case 'prDraft': {
        const work = workspace(t);
        const repo = work.status();
        ensure(repo, 'NEED_GIT', 'Git リポジトリで利用できます。');
        // Keep one row per changed path in generated PR summaries (t3code #60081).
        const seenPaths = new Set();
        const files = [];
        for (const f of repo.files) {
          if (seenPaths.has(f.path)) continue;
          seenPaths.add(f.path);
          files.push(`- \`${f.path}\` (${f.code})`);
        }
        const applied = [];
        if (!files.length) {
          for (const c of t.changes) {
            if (c.status !== 'applied' || seenPaths.has(c.path)) continue;
            seenPaths.add(c.path);
            applied.push(`- \`${c.path}\``);
          }
        }
        const lastCheck = t.messages.findLast(m => m.check);
        const title = 'feat: ' + t.title.replace(/\s+/g, ' ').slice(0, 68);
        const body = [
          '## Summary',
          `- Thread: ${t.title}`,
          repo.branch ? `- Branch: \`${repo.branch}\`` : null,
          '',
          '## Changes',
          ...(files.length ? files : applied.length ? applied : ['- （変更ファイルなし）']),
          '',
          '## Verification',
          lastCheck
            ? `- \`${lastCheck.check.command || lastCheck.check.path}\` — exit ${lastCheck.check.code ?? '—'}`
            : '- （未実行）'
        ].filter(v => v !== null).join('\n');
        const cmd = `gh pr create --title ${JSON.stringify(title)} --body ${JSON.stringify(body)}`;
        return { branch: repo.branch, title, body, command: cmd };
      }
      case 'diff': {
        const c = byId(t.changes, input.change);
        return { ...summarize(c), parts: changes(c.before, c.after) };
      }
      case 'report': {
        const m = byId(t.messages, input.message);
        ensure(m.report, 'NO_REPORT');
        return analysis.preview(m.report, input.part);
      }
      case 'reportArtifact': {
        const m = byId(t.messages, input.message);
        ensure(m.report, 'NO_REPORT');
        const info = await analysis.inspectArtifacts(m.report);
        const handle = issueReportHandle(info.engineDir, info.interactive, info.canDownloadBundle ? info.verified.evidence_sha256 : null);
        const baseUrl = '/report-artifact/' + handle + '/';
        return {
          handle,
          entryUrl: baseUrl + encodeURIComponent(info.entryFile),
          entryFile: info.entryFile,
          isHtml: info.isHtml,
          interactive: info.interactive,
          totalBytes: info.totalBytes,
          canRerender: info.canRerender,
          legacyReplay: info.legacyReplay,
          quality: info.quality,
          bundleUrl: info.canDownloadBundle ? baseUrl + 'review.zip' : null,
          has3dViewer: info.has3dViewer,
          hasTacticalLab: info.hasTacticalLab,
          viewer3dUrl: info.viewer3dPath ? baseUrl + info.viewer3dPath : null,
          tacticalLabUrl: info.tacticalLabPath ? baseUrl + info.tacticalLabPath : null,
          sampleThumbs: (info.sampleThumbs || []).map(p => ({ name: basename(p), url: baseUrl + p })),
          files: info.files.map(f => ({
            ...f,
            url: baseUrl + encodeURIComponent(f.name),
            downloadUrl: baseUrl + encodeURIComponent(f.name) + '?download=1'
          })),
          mediaCounts: info.mediaCounts,
          reportMeta: { skill_id: info.reportMeta.skill_id, coverage: info.reportMeta.coverage, run_id: info.reportMeta.run_id }
        };
      }
      case 'gcsPublishStatus': {
        return gcsPublisher.status();
      }
      case 'gcsPublishPlan': {
        const m = byId(t.messages, input.message);
        ensure(m.report, 'NO_REPORT');
        const info = await analysis.inspectArtifacts(m.report);
        return gcsPublisher.plan({ engineDir: info.engineDir, reportMeta: info.reportMeta, input });
      }
      case 'gcsPublishApply': {
        return gcsPublisher.apply({ planId: input.planId, confirm: input.confirm === true, account: input.account });
      }
      case 'worktreeInspect': {
        ensure(t.branch, 'WORKTREE_MISSING', 'このスレッドには専用の作業ツリーがありません。', 404);
        return inspectWorktree(baseWorkspace(t.repo).root, store.dir, t.id, t.branch);
      }
      case 'handoff': {
        const agent = externalAgents.find(a => a.id === input.agent);
        ensure(agent, 'NO_AGENT', '指定した外部エージェントが見つかりません。', 404);
        const work = workspace(t);
        const brief = typeof input.brief === 'string' && allowedText(input.brief) ? input.brief.trim().slice(0, 400) : '';
        return { agent, cwd: work.root, command: handoffCommand(agent.id, work.root, brief) };
      }
      case 'stop': {
        const job = jobs.get(t.id);
        ensure(job && job.view.id === input.runId, 'RUN_FINISHED', 'この実行は終了しました。', 409);
        job.controller.abort();
        return {};
      }
      case 'steer': {
        const job = jobs.get(t.id);
        ensure(job, 'RUN_FINISHED', '実行中の処理がありません。', 409);
        const note = typeof input.prompt === 'string' ? input.prompt.trim() : '';
        ensure(note && allowedText(note) && Buffer.byteLength(note) <= 4096, 'BAD_PROMPT', '途中修正の内容を確認してください。');
        ensure(job.steers.length < 5, 'QUEUE_FULL', '途中修正は5件までです。');
        job.steers.push(note);
        for (const fn of job.steerListeners) fn(note);
        job.view.steps.push({ label: '途中修正を受付', detail: note.slice(0, 60), at: Date.now() });
        publish();
        return { queued: job.steers.length };
      }
      case 'queueAdd': {
        ensure(!t.archived, 'ARCHIVED', '復元してから操作してください。');
        const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
        ensure(prompt && allowedText(prompt) && Buffer.byteLength(prompt) <= 16384, 'BAD_PROMPT', 'キーを含まない16 KiB以内のメッセージを入力してください。');
        const q = queues.get(t.id) ?? [];
        ensure(q.length < 10, 'QUEUE_FULL', 'キューは10件まで積めます。', 409);
        const item = {
          id: randomUUID(), prompt, model: input.model || t.model || 'local', mode: input.mode || t.mode || 'ask',
          skill: input.skill || '', attachments: Array.isArray(input.attachments) ? input.attachments : [],
          studioConsent: input.studioConsent, steer: !!input.steer
        };
        q.push(item);
        queues.set(t.id, q);
        publish();
        return { id: item.id, count: q.length };
      }
      case 'queueReorder': {
        const q = queues.get(t.id) ?? [];
        const from = q.findIndex(item => item.id === input.itemId);
        ensure(from >= 0, 'MISSING_ITEM', '対象が見つかりません。', 404);
        const to = Math.max(0, Math.min(q.length - 1, Number(input.toIndex)));
        ensure(Number.isInteger(to));
        const [moved] = q.splice(from, 1);
        q.splice(to, 0, moved);
        publish();
        return { count: q.length };
      }
      case 'queueRemove': {
        const q = queues.get(t.id) ?? [];
        const idx = q.findIndex(item => item.id === input.itemId);
        if (idx >= 0) q.splice(idx, 1);
        if (!q.length) queues.delete(t.id);
        publish();
        return { count: q.length };
      }
      case 'procStart': {
        ensure(testsEnabled && input.confirm === true, 'TEST_DISABLED', 'バックグラウンドプロセスの起動を許可していません。', 403);
        const work = workspace(t);
        return procManager.start(t.id, work.root, input.command);
      }
      case 'procStop': {
        return procManager.stop(input.procId);
      }
    }
    ensure(t.revision === input.revision, 'STALE_THREAD', 'スレッドが更新されました。もう一度確認してください。', 409);
    if (op === 'fork') {
      const last = byId(t.messages, input.message);
      const sliced = t.messages.slice(0, t.messages.indexOf(last) + 1).map(({ proposals, plan, usage, ...m }) => m);
      const baseTitle = t.title.replace(/(?: の分岐)+$/, '');
      const fallbackUser = baseTitle === '新しいスレッド' ? sliced.find(m => m.role === 'user')?.text?.replace(/\s+/g, ' ').slice(0, 44) : '';
      const next = newThread(((fallbackUser || baseTitle).slice(0, 112) + ' の分岐'));
      next.messages = sliced;
      next.model = t.model;
      next.match = t.match;
      // Preserve origin repository & title so forks stay in their original project
      // and retain context lineage even if the parent is archived or removed (t3code #59996 / #59707).
      if (!input.repo && t.repo) next.repo = t.repo;
      next.source = t.id;
      next.sourceTitle = t.title;
      return create(next, { ...input, repo: input.repo ?? t.repo });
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
    if (op === 'execCommand') {
      ensure(testsEnabled && input.confirm === true, 'TEST_DISABLED', 'コマンドの実行を許可していません。', 403);
      const work = workspace(t);
      const label = typeof input.command === 'string' ? input.command.trim().slice(0, 32) : 'コマンド';
      return running(t, label || 'コマンド', context => runTerminalCommand(work.root, input.command, context));
    }
    if (op === 'rerenderReport') {
      const m = byId(t.messages, input.message);
      ensure(m.report && input.confirm === true, 'NO_REPORT', '保存したレポートを確認してください。');
      return running(t, '保存した映像からレポートを再生成', async ({ signal, progress }) => {
        progress('保存済みの分析データと映像を照合');
        const report = await analysis.rerender(m.report, signal);
        progress('新しいレポートと根拠を照合', report.run_sha256.slice(0, 12));
        return { via: 'local', text: '保存した分析結果から新版を作成しました。元のレポートはそのまま残っています。', report };
      });
    }
    if (op === 'execute' || op === 'retryExecute') {
      ensure(!offline, 'OFFLINE', 'オフラインでは外部の分析を起動できません。', 403);
      const m = byId(t.messages, input.message);
      const isRetry = op === 'retryExecute';
      const retryMode = isRetry ? input.mode : 'execute';
      ensure(['execute', 'rerun', 'rerender'].includes(retryMode), 'INVALID_PLAN', '実行モードを確認してください。');
      ensure(m.plan && m.plan.fields.plan_sha256 === input.sha, 'INVALID_PLAN', '実行する計画を再確認してください。', 409);
      if (isRetry) {
        ensure(m.failed, 'INVALID_PLAN', '失敗した計画のみ再実行できます。', 409);
        if (retryMode === 'rerender') {
          ensure(m.failed.canRerender && typeof m.failed.rerenderDir === 'string',
            'INVALID_PLAN', '再レンダリング元の report_data.json が見つかりません。', 409);
        }
      } else {
        ensure(!m.started, 'INVALID_PLAN', '実行する計画を再確認してください。', 409);
      }
      const prevFailed = m.failed;
      delete m.failed;
      m.started = true;
      return running(t, skillLabel(m.plan.spec.skill), async ({ signal, progress }) => {
        try {
          let executablePlan = m.plan;
          let videoPath = m.plan.spec.videos?.[0];
          const archived = retryMode === 'rerender' && existsSync(join(field, prevFailed.rerenderDir, 'vertex_audit.json'));
          if (m.plan.studioTarget && !archived) {
            let lastPct = -5;
            progress('dev から動画をキャッシュへ取得');
            const fetched = await studio.downloadTarget(m.plan.studioTarget, {
              signal,
              onProgress: ev => {
                if (ev?.phase === 'video_cache') {
                  progress('動画キャッシュ再利用');
                } else if (ev?.phase === 'download' && ev.total > 0) {
                  const pct = Math.min(100, Math.round((ev.completed / ev.total) * 100));
                  if (pct >= lastPct + 5 || pct === 100) {
                    lastPct = pct;
                    progress('動画を取得中', pct + '%');
                  }
                }
              }
            });
            videoPath = fetched.path;
          }
          if (retryMode === 'rerender') {
            const engineDir = join(field, prevFailed.rerenderDir);
            const reportData = join(engineDir, 'report_data.json');
            const seededAnnos = join(engineDir, 'initial_annotations.json');
            progress('既存結果から再レンダリング');
            executablePlan = analysis.plan({
              ...m.plan.spec,
              videos: !archived && videoPath ? [videoPath] : m.plan.spec.videos,
              allowVertexMedia: true,
              rerenderFrom: reportData,
              ...(existsSync(seededAnnos) ? { seededAnnosJson: seededAnnos } : {})
            });
          } else if (m.plan.studioTarget) {
            let clipsSpec;
            if (m.plan.spec.useAnnotations !== false) {
              const segs = studio.targetSegments(m.plan.studioTarget);
              if (segs.length) {
                const clipsDir = join(field, 'temp', 'studio-clips');
                mkdirSync(clipsDir, { recursive: true, mode: 0o700 });
                clipsSpec = join(clipsDir, m.plan.fields.plan_sha256.slice(0, 16) + '.json');
                const specRows = segs.map((s, idx) => ({
                  id: 'clip_' + String(idx + 1).padStart(2, '0'),
                  start_sec: s.start_sec,
                  duration_sec: Math.max(4, Math.min(20, Number((s.end_sec - s.start_sec).toFixed(2))))
                }));
                writeFileSync(clipsSpec, JSON.stringify(specRows, null, 2) + '\n', { mode: 0o600 });
                progress('注釈タイムスタンプを反映', segs.length + '区間');
              }
            }
            progress('実行計画を照合');
            executablePlan = analysis.plan({
              ...m.plan.spec,
              videos: [videoPath],
              allowVertexMedia: true,
              ...(clipsSpec ? { clipsSpec } : {})
            });
          } else {
            progress('実行計画を再照合');
          }
          const report = await analysis.execute(executablePlan, signal);
          progress('成果物と根拠を照合', report.run_sha256.slice(0, 12));
          return { via: 'local', text: retryMode === 'rerender'
            ? '既存分析結果からレポートを再レンダリングし、根拠を照合しました（Vertex AI 再課金なし）。'
            : '分析を完了し、レポートと根拠を照合しました。', report };
        } catch (error) {
          m.failed = {
            at: Date.now(),
            canRerender: Boolean(error?.analysisRetry?.canRerender ?? (retryMode === 'rerender' && prevFailed?.canRerender)),
            ...((error?.analysisRetry?.rerenderDir || (retryMode === 'rerender' && prevFailed?.rerenderDir))
              ? { rerenderDir: error?.analysisRetry?.rerenderDir ?? prevFailed.rerenderDir } : {})
          };
          throw error;
        }
      });
    }
    if (op === 'worktreeRemove') {
      ensure(t.branch && input.confirm === true, 'WORKTREE_MISSING', '削除する作業ツリーを確認してください。');
      const oldBranch = t.branch;
      removeWorktree(baseWorkspace(t.repo).root, store.dir, t.id, oldBranch, input.deleteBranch === true);
      t.branch = null;
      t.messages.push(message('system', '専用作業ツリー（' + oldBranch + '）を削除しました。会話履歴は保持されています。'));
      save(t);
      return {};
    }
    if (op === 'gitStage') {
      const git = workspace(t).stage(input.path);
      save(t);
      return { git };
    }
    if (op === 'gitUnstage') {
      const git = workspace(t).unstage(input.path);
      save(t);
      return { git };
    }
    if (op === 'gitStageAll') {
      const git = workspace(t).stageAll();
      save(t);
      return { git };
    }
    if (op === 'gitUnstageAll') {
      const git = workspace(t).unstageAll();
      save(t);
      return { git };
    }
    if (op === 'gitDiscard') {
      ensure(input.confirm === true, 'DISCARD_CONFIRM', '破棄する変更を確認してください。');
      const git = workspace(t).discard(input.path);
      t.messages.push(message('system', '作業ファイルの変更を破棄しました: ' + input.path));
      save(t);
      return { git };
    }
    if (op === 'gitCommit') {
      ensure(input.confirm === true, 'COMMIT_CONFIRM', 'コミット内容を確認してください。');
      const result = workspace(t).commit(input.message, input.paths, { stagedOnly: input.stagedOnly === true });
      t.messages.push(message('system', `コミット ${result.sha} を作成しました（${result.count}件）: ${result.message}`));
      save(t);
      return result;
    }
    update(t, op, input);
    return {};
  }

  async function close() {
    closed = true;
    procManager.closeAll();
    reportHandles.clear();
    studio.close();
    publish();
    for (const job of jobs.values()) job.controller.abort();
    await Promise.allSettled([...jobs.values()].map(job => job.done));
    store.close();
  }
  return {
    dispatch,
    media: studio.range,
    resolveReportArtifact,
    reportBundle: handle => {
      const entry = activeReportHandle(handle);
      return entry?.bundleDigest ? entry : null;
    },
    uploadRoot: () => field,
    get cursor() { return cursor; },
    onChange(callback) {
      signal.once('update', callback);
      return () => signal.off('update', callback);
    },
    close: () => closing ??= close()
  };
}
