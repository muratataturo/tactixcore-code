import { $, h, button, tool, time, ask, modal, notify, duration, showError, fail, copy, storageGet, storageSet, storageRemove, skipShortcut } from './render.mjs';
import { icon } from './icons.mjs';
import { normalizeSearchText, rankFuzzyMatch, parseSseChunks, parseFileJumpQuery, disambiguateFilePaths, formatBytesJa, clampLineNumber } from './text.mjs';
import { timeline, activeRun } from './timeline.mjs';
import { composer } from './composer.mjs';
import { inspector } from './inspector.mjs';

const requestedThread = new URLSearchParams(location.search).get('thread');
const token = location.hash.slice(1) || storageGet('sessionStorage', 'ade.token');
if (location.hash) {
  history.replaceState(null, '', '/');
  storageSet('sessionStorage', 'ade.token', token);
  storageRemove('sessionStorage', 'ade.thread');
} else if (location.search) {
  history.replaceState(null, '', '/');
}
const narrow = matchMedia('(max-width: 760px)');
const compact = matchMedia('(max-width: 1080px)');
const apple = /Mac|iPhone|iPad/.test(navigator.platform);
const theme = () => document.documentElement.dataset.theme;
document.documentElement.dataset.theme = storageGet('localStorage', 'ade.theme') === 'dark' ? 'dark' : 'light';
const broadcast = () => document.documentElement.dataset.broadcast === 'on';
document.documentElement.dataset.broadcast = storageGet('localStorage', 'ade.broadcast') === 'on' ? 'on' : 'off';
function toggleBroadcast() {
  const next = !broadcast();
  document.documentElement.dataset.broadcast = next ? 'on' : 'off';
  storageSet('localStorage', 'ade.broadcast', next ? 'on' : 'off');
  notify(next ? '画面共有マスク ON' : '画面共有マスク OFF');
  if (state) render();
}

let info, state, panel, compose, online = true, switching, pending = false;
let previousThreadId = null, lastGitSyncAt = Date.now();
let archive = false, drawer = false, collapsed = storageGet('localStorage', 'ade.sidebar') === 'closed';
let threadGroup = 'all', threadQuery = '';
let view = 'chat', panelHidden = storageGet('localStorage', 'ade.panel') === 'closed';
const thread = () => state.thread;
const ctx = {
  thread, state: () => state, info: () => info, online: () => online, query, action, sample, settings, fork, stop, chat, showPanel, hidePanel, tests,
  open: (...args) => panel.open(...args),
  fill: value => compose.fill(value), attach: file => compose.attach(file), models: () => compose.modelDialog(),
  thinking: () => compose.thinkingDialog(),
  refreshVertex: async () => {
    const res = await query('vertexStatus');
    info.vertex = res.vertex;
    info.openRouterAvailable = res.openRouterAvailable;
    info.providerAvailable = res.providerAvailable;
    compose.render();
    notify(res.vertex?.available
      ? 'Vertex AI 認証を確認しました（' + (res.vertex.project || 'API key') + ' / ' + res.vertex.location + '）'
      : (res.vertex?.reason || 'Vertex AI の認証を確認できませんでした。'), !res.vertex?.available);
    return res;
  },
  quote: (text, intent) => compose.quote(text, intent),
  cite: entry => compose.cite(entry),
  jumpToMessage: id => {
    if (!id) return;
    chat();
    const target = $('messages').querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
    if (!target) return notify('元のメッセージが見つかりませんでした。', true);
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
    if (!reducedMotion) {
      target.classList.remove('cite-flash');
      void target.offsetWidth;
      target.classList.add('cite-flash');
    }
  },
  startStudio: async (ticket, library) => {
    if (pending || switching) fail('前の操作の完了をお待ちください。');
    pending = true;
    try {
      const { id } = await api('studioStart', { ticket, confirm: true });
      await switchTo(id, true, { tab: 'studio', library });
      $('timeline').scrollTop = 0;
    } finally { pending = false; }
  },
  startStudioVideo: async (params, library) => {
    if (pending || switching) fail('前の操作の完了をお待ちください。');
    pending = true;
    try {
      const { id } = await api('studioVideoPlan', { ...params, confirm: true });
      await switchTo(id, true, { tab: 'studio', library });
      const tl = $('timeline');
      tl.scrollTop = tl.scrollHeight;
    } finally { pending = false; }
  },
  swap: async id => {
    const other = thread().id;
    await switchTo(id);
    if (thread().id === id) panel.open('compare', { other });
  },
  sendLocal: async prompt => { await action('send', { model: 'local', mode: 'ask', prompt }); chat(); },
  uploadVideo: (file, onProgress) => new Promise((resolve, reject) => {
    if (!token) return reject(new Error('ターミナルに表示された起動用リンクから開いてください。'));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload', true);
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name || 'match.mp4'));
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(Object.assign(new Error(data.code || 'UPLOAD_FAILED'), { display: data.message || 'アップロードに失敗しました。' }));
    };
    xhr.onerror = () => reject(Object.assign(new Error('UPLOAD_FAILED'), { display: '通信エラーによりアップロードできませんでした。' }));
    xhr.send(file);
  })
};

async function api(op, input = {}) {
  if (!token) fail('ターミナルに表示された起動用リンクから開いてください。');
  const res = await fetch('/api/' + op, {
    method: 'POST', credentials: op === 'reportArtifact' || op === 'studio' && ['play', 'stop'].includes(input.action) ? 'same-origin' : 'omit',
    cache: 'no-store', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(input)
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.code), { display: data.message, code: data.code, status: res.status });
  return data;
}
function query(op, extra = {}) { return api(op, { id: thread().id, ...extra }); }

async function action(op, extra = {}) {
  if (pending || switching) fail('前の操作が完了するまでお待ちください。');
  const t = thread();
  pending = true;
  try {
    const result = await api(op, { ...extra, id: t.id, revision: t.revision });
    if (op === 'archive' && !t.archived) {
      archive = false;
      await switchTo(undefined, true);
    } else {
      if (op === 'archive') archive = false;
      await refresh(t.id, true, !['rename', 'pin', 'fork'].includes(op));
    }
    return result;
  } catch (error) {
    if (error.status === 409) await refresh(t.id, true);
    throw error;
  } finally { pending = false; }
}

async function refresh(id, git = false, end = false) {
  const next = await api('state', { id, git, revision: git ? undefined : thread().revision });
  if (switching || id !== thread().id || next.cursor < state.cursor) return;
  if (next.unchanged) {
    const wasRunning = !!thread().running;
    state.cursor = next.cursor;
    state.threads = next.threads;
    thread().running = next.running;
    thread().queue = next.queue ?? [];
    thread().procs = next.procs ?? [];
    renderThreads(); renderLineage(); renderTasks(); renderBgWork(); renderStatus();
    // Avoid rebuilding composer controls while the user is actively typing during streaming (t3code #57122).
    if (document.activeElement === $('prompt') && wasRunning === !!next.running) {
      compose.renderQueue?.();
    } else {
      compose.render();
    }
    if (next.running) renderTimeline(false, true);
    if (panel.current().tab === 'compare' || panel.current().tab === 'terminal') panel.draw(true);
    return;
  }
  const changed = next.thread.revision !== thread().revision;
  if (!git) { next.git = state.git; next.rootPath = state.rootPath; }
  if (changed) panel.invalidate(state.thread, next.thread);
  state = next;
  render(end);
}

async function handleCursor(nextCursor) {
  if (!Number.isInteger(nextCursor) || nextCursor <= state.cursor) return;
  while (switching || pending) await new Promise(resolve => setTimeout(resolve, 50));
  if (nextCursor <= state.cursor) return;
  await refresh(thread().id);
  await new Promise(resolve => setTimeout(resolve, 50));
}

async function listenSse() {
  const response = await fetch('/api/events', {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' }
  });
  if (response.status === 403) {
    throw Object.assign(new Error('forbidden'), { status: 403 });
  }
  if (!response.ok || !response.body) {
    throw Object.assign(new Error('sse_unavailable'), { status: response.status });
  }
  if (!online) {
    online = true;
    renderStatus();
    notify('接続が戻りました');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parsed = parseSseChunks(buf);
      buf = parsed.rest;
      for (const evt of parsed.events) {
        await handleCursor(evt?.cursor);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function listen() {
  let useSse = typeof TextDecoder === 'function';
  while (true) {
    try {
      if (useSse) {
        await listenSse();
        continue;
      }
      const response = await api('watch', { cursor: state.cursor });
      if (!online) {
        online = true;
        renderStatus();
        notify('接続が戻りました');
      }
      await handleCursor(response.cursor);
    } catch (error) {
      if (error.status === 403) {
        if (online) { online = false; renderStatus(); }
        notify('ADE を再起動した場合は新しいリンクから開いてください。', true);
        return;
      }
      if (useSse && (error.message === 'sse_unavailable' || error.status === 404)) {
        // Fall back to POST /api/watch if SSE endpoint is unavailable.
        useSse = false;
        continue;
      }
      if (online) { online = false; renderStatus(); }
      await new Promise(resolve => setTimeout(resolve, 2200));
    }
  }
}

function layout() {
  const mobilePane = narrow.matches && view === 'panel';
  $('shell').classList.toggle('hide-sidebar', compact.matches ? !drawer : collapsed);
  $('shell').classList.toggle('hide-panel', narrow.matches ? !mobilePane : panelHidden);
  $('shell').classList.toggle('only-panel', mobilePane);
  if ($('shell').classList.contains('hide-panel')) panel?.current().video?.player.pause();
  $('shade').hidden = !drawer || !compact.matches;
  if (state) renderTop();
}
function chat() { view = 'chat'; drawer = false; layout(); }
function showPanel() {
  view = 'panel';
  drawer = false;
  panelHidden = false;
  if (!narrow.matches) storageSet('localStorage', 'ade.panel', 'open');
  layout();
}
function hidePanel() {
  view = 'chat';
  if (!narrow.matches) { panelHidden = true; storageSet('localStorage', 'ade.panel', 'closed'); }
  layout();
}
function captureScrollAnchor() {
  const scroller = $('timeline');
  if (!scroller) return null;
  const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 100;
  if (near) return null;
  const topEdge = scroller.getBoundingClientRect().top;
  const nodes = scroller.querySelectorAll('[data-msg-id]');
  for (let i = 0; i < nodes.length; i++) {
    const rect = nodes[i].getBoundingClientRect();
    if (rect.bottom > topEdge + 8) {
      return { id: nodes[i].getAttribute('data-msg-id'), offset: rect.top - topEdge };
    }
  }
  return null;
}

function restoreScrollAnchor(anchor) {
  if (!anchor) return;
  const scroller = $('timeline');
  if (!scroller) return;
  const node = scroller.querySelector(`[data-msg-id="${CSS.escape(anchor.id)}"]`);
  if (!node) return;
  const delta = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(delta) > 1) scroller.scrollTop += delta;
}

function toggleSidebar() {
  const anchor = captureScrollAnchor();
  if (compact.matches) drawer = !drawer;
  else {
    collapsed = !collapsed;
    storageSet('localStorage', 'ade.sidebar', collapsed ? 'closed' : 'open');
  }
  layout();
  if (anchor && !document.hidden) requestAnimationFrame(() => restoreScrollAnchor(anchor));
}

async function switchTo(id, internal = false, viewState) {
  while (switching) await switching;
  if (pending && !internal) fail('処理が完了してからスレッドを切り替えてください。');
  // Disable controls bound to the old thread until the new snapshot arrives.
  // Sidebar navigation can still queue a comparison against the new thread.
  $('shell').setAttribute('aria-busy', 'true');
  $('panes').inert = $('top').inert = true;
  const prevId = state?.thread?.id;
  switching = api('state', { id, git: true });
  try {
    state = await switching;
    if (prevId && prevId !== thread().id) previousThreadId = prevId;
    if (viewState) Object.assign(panel.current(), viewState);
    if (panel.current().library) await panel.checkStudio().catch(() => {});
    archive = thread().archived;
    storageSet('sessionStorage', 'ade.thread', thread().id);
    if ($('find-bar') && !$('find-bar').hidden) { $('find-bar').hidden = true; $('find-bar').replaceChildren(); }
    $('panel').replaceChildren();
    chat();
    render(true, true);
  } finally {
    switching = undefined;
    $('panes').inert = $('top').inert = false;
    $('shell').removeAttribute('aria-busy');
  }
}

async function compare() {
  while (switching) await switching;
  return panel.open('compare');
}
async function create(values = {}) {
  const result = await api('create', values);
  await switchTo(result.id);
  if (!values.sample) $('prompt').focus();
}
async function sample() { await create({ sample: true }); }

function workspaceDialog(title, run, intro, sampleOption, defaultRepo = '') {
  const box = h('div', 'dialog-body');
  const close = modal(title, box);
  let selectedRepo = defaultRepo;
  const repos = info.relatedRepos ?? [];
  const folderLabel = () => selectedRepo || info.project;
  let folderBtn, branchBtn;
  function refreshChoices() {
    const nextFolder = choice('元のフォルダ', '承認した変更を ' + folderLabel() + ' に反映',
      'folder', () => { close(); return run(selectedRepo ? { repo: selectedRepo } : {}); });
    const nextBranch = choice('専用の Git 作業ツリー', 'Git を確認中…', 'branch', null, true);
    if (folderBtn) folderBtn.replaceWith(nextFolder); else box.append(nextFolder);
    if (branchBtn) branchBtn.replaceWith(nextBranch); else box.append(nextBranch);
    folderBtn = nextFolder;
    branchBtn = nextBranch;
    const reqRepo = selectedRepo;
    api('main', reqRepo ? { repo: reqRepo } : {}).then(({ head }) => {
      if (reqRepo !== selectedRepo) return;
      const ready = choice('専用の Git 作業ツリー', head
        ? folderLabel() + ' の HEAD ' + head.slice(0, 8) + ' からブランチを作成。未コミットの変更は含みません。'
        : 'コミットのある Git プロジェクトで利用できます。', 'branch',
      () => { close(); return run({ isolated: true, head, ...(selectedRepo ? { repo: selectedRepo } : {}) }); }, !head);
      branchBtn.replaceWith(ready);
      branchBtn = ready;
    }).catch(showError);
  }
  box.append(h('p', 'muted', intro));
  if (repos.length && sampleOption) {
    box.append(h('div', 'sidebar-groups',
      [['', info.project], ...repos.map(r => [r, r])].map(([val, label]) =>
        h('button', {
          type: 'button',
          class: 'group-pill' + (selectedRepo === val ? ' active' : ''),
          onclick: e => {
            selectedRepo = val;
            for (const b of e.currentTarget.parentElement.children) b.classList.toggle('active', b === e.currentTarget);
            refreshChoices();
          }
        }, label))));
  }
  refreshChoices();
  if (sampleOption) box.append(choice('サンプル試合', '架空のシュート記録をこのスレッドに読み込む', 'pitch', () => { close(); return sample(); }));
}
function projectSwitcher() {
  const repos = info.relatedRepos ?? [];
  if (!repos.length) return settings();
  const box = h('div', 'dialog-body');
  const close = modal('プロジェクトを切り替えて新規スレッド作成', box);
  box.append(h('p', 'muted', '兄弟リポジトリ（Code / Harness / Router）をスレッド単位で切り替えられます。'),
    choice(info.project + '（現在の既定）', 'メインの作業フォルダで新しいスレッドを作成', 'folder', () => {
      close();
      workspaceDialog('新しいスレッド（' + info.project + '）', create, '作業するフォルダを選んでください。', true, '');
    }),
    ...repos.map(repo => choice(repo, '兄弟リポジトリで新しいスレッドを作成', 'branch', () => {
      close();
      workspaceDialog('新しいスレッド（' + repo + '）', create, repo + ' で作業するフォルダを選んでください。', false, repo);
    })));
}
function newDialog() { workspaceDialog('新しいスレッド', create, '作業するフォルダを選んでください。', true); }
function choice(label, detail, symbol, run, disabled = false) {
  return h('button', { class: 'choice', disabled, onclick: run }, icon(symbol, 18),
    h('div', '', h('b', 'truncate', label), detail && h('small', '', detail)), h('span', 'push'), icon('right', 14));
}

function handoffDialog(preselect, brief = '') {
  const agents = info.agents ?? [];
  const box = h('div', 'dialog-body');
  const close = modal('外部コーディングエージェントへ引き継ぐ', box);
  if (!agents.length) {
    box.append(h('p', 'muted', 'この端末の PATH 上に Codex / Claude Code / OpenCode / Orca が見つかりませんでした。ADE 内の Pi（変更提案モード）で引き続き作業できます。'));
    return;
  }
  const preferred = agents.find(a => a.id === preselect) ?? agents[0];
  box.append(h('p', 'muted', '現在の作業フォルダ（worktree を含む）で別エージェントを起動するコマンドをコピーできます。分析の Pi とは別のエージェントを自動選択しています。'));
  for (const agent of agents) {
    const isPref = agent.id === preferred.id;
    box.append(choice(agent.name + (isPref ? '（推奨）' : ''), agent.role, 'agent', async () => {
      const res = await query('handoff', { agent: agent.id, brief });
      close();
      await copy(res.command);
      notify(agent.name + ' の起動コマンドをコピーしました');
    }));
  }
}

function fork(m, develop = false) {
  const id = thread().id;
  const external = info.agents?.[0];
  workspaceDialog(develop ? '開発スレッドへ引き継ぐ' : 'ここから分岐', async options => {
    if (thread().id !== id) return;
    const result = await action('fork', { message: m.id, ...options });
    await switchTo(result.id);
    if (develop && thread().id === result.id) {
      const note = m.report ? '分析の実行記録 ' + m.report.run_sha256 + '\n' + m.report.directory : m.text;
      compose.quote(note, 'この結果を再現するテストと、分析ロジックの改善案を作成してください。');
      if (!narrow.matches) panel.open('files');
      if (external) notify('専用スレッドを作成しました。メニューから ' + external.name + ' へ引き継ぐこともできます。');
    }
  }, 'この発言までの会話を引き継ぎます。ファイルの状態は戻さず、未承認の変更案と実行権限はコピーしません。' +
    (develop ? (external ? ' 作成後、Pi または ' + external.name + ' へ引き継げます。' : ' 依頼は下書きに入ります。内容を確認してから送信できます。') : ''));
}

async function tests() {
  const t = thread();
  if (!info.testsEnabled) {
    modal('テストの設定', h('div', 'dialog-body', h('p', '', '信頼できるプロジェクトでのみ、次のように起動してください。'),
      h('pre', 'raw', 'tactixcore-code ade --workspace . --allow-tests'),
      h('p', 'muted', 'テストにはこのコンピュータのユーザー権限があります。デモとオフラインでは、ファイルの構文チェックを利用できます。')));
    return;
  }
  const yes = await ask({ title: 'node --test を実行しますか？', submit: 'テストを実行',
    detail: [h('code', '', state.rootPath), h('p', '', '反映済みの内容が対象です。テストはこの端末の権限で実行され、ファイル変更や外部通信が可能です。信頼できるコードだけ実行してください。')] });
  if (yes && thread().id === t.id) { await action('test', { confirm: true }); chat(); }
}
async function rename() {
  const title = await ask({ title: 'スレッド名を変更', initial: thread().title, submit: '保存' });
  if (title) await action('rename', { title });
}
async function stop(runId) {
  await query('stop', { runId });
  notify('停止をリクエストしました');
}
async function switchToPrevious() {
  if (!previousThreadId || !state.threads.some(t => t.id === previousThreadId)) {
    return notify('直前に開いたスレッドはありません。', true);
  }
  await switchTo(previousThreadId);
}
async function removeWorktreeDialog() {
  const t = thread();
  if (!t.branch) return;
  const infoWt = await query('worktreeInspect');
  const nested = infoWt.nestedWorktrees ?? [];
  const dirtyTotal = infoWt.dirtyTotal ?? infoWt.dirty.length;
  const ignoredTotal = infoWt.ignoredTotal ?? infoWt.ignored.length;
  if (nested.length > 0) {
    modal('作業ツリーを削除できません', h('div', 'dialog-body',
      h('div', 'callout danger',
        h('b', '', '内部に別の Git 作業ツリーまたはリポジトリがあります（' + nested.length + ' 件）'),
        h('pre', 'raw', nested.slice(0, 10).join('\n'))),
      h('p', 'muted', 'データを失わないよう、内側のリポジトリの保存先を確認してからやり直してください。')));
    return;
  }
  const details = [
    h('p', '', 'ブランチ: ', h('code', '', infoWt.branch)),
    dirtyTotal > 0 && h('div', 'callout',
      h('b', '', '未コミットの変更が ' + dirtyTotal + ' 件あります：'),
      h('pre', 'raw', (() => {
        let out = '';
        const cap = Math.min(10, infoWt.dirty.length);
        for (let i = 0; i < cap; i++) out += (i ? '\n' : '') + infoWt.dirty[i].code + ' ' + infoWt.dirty[i].path;
        return out + (dirtyTotal > 10 ? '\n…ほか ' + (dirtyTotal - 10) + ' 件' : '');
      })())),
    ignoredTotal > 0 && h('div', 'callout',
      h('b', '', 'Git 管理外のローカルファイル（.env 等）が ' + ignoredTotal + ' 件削除されます：'),
      h('pre', 'raw', infoWt.ignored.slice(0, 10).join('\n')
        + (ignoredTotal > 10 ? '\n…ほか ' + (ignoredTotal - 10) + ' 件' : ''))),
    h('p', 'muted', '削除しても会話履歴はこのスレッドに残ります。')
  ];
  const yes = await ask({
    title: '専用作業ツリーを削除しますか？',
    detail: details,
    submit: '作業ツリーを削除'
  });
  if (yes && thread().id === t.id) {
    await action('worktreeRemove', { confirm: true, deleteBranch: false });
  }
}
function openFindBar() {
  const bar = $('find-bar');
  if (!bar) return;
  const returnFocus = document.activeElement instanceof HTMLElement && !bar.contains(document.activeElement)
    ? document.activeElement : null;
  bar.hidden = false;
  bar.className = 'find-bar';
  let matches = [], idx = 0, caseSensitive = false;
  const counter = h('span', 'count', '0 件');
  const input = h('input', {
    type: 'search',
    placeholder: 'スレッド内を検索…（Enter で次へ）',
    'aria-label': 'スレッド内を検索',
    oninput: () => runSearch(0),
    onkeydown: e => {
      if (skipShortcut(e)) return;
      if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') closeFind();
    }
  });
  // Always recompute matches and reset stale counts when toggling options (orca #73819).
  const caseBtn = h('button', {
    type: 'button',
    class: 'group-pill',
    title: '大文字・小文字を区別',
    'aria-pressed': 'false',
    onclick: () => {
      caseSensitive = !caseSensitive;
      caseBtn.classList.toggle('active', caseSensitive);
      caseBtn.setAttribute('aria-pressed', String(caseSensitive));
      runSearch(0);
    }
  }, 'Aa');
  function runSearch(nextIdx) {
    const raw = input.value.trim();
    if (!raw) {
      matches = [];
      idx = 0;
      counter.textContent = '0 件';
      return;
    }
    const q = caseSensitive ? raw.normalize('NFC') : normalizeSearchText(raw);
    matches = thread().messages.filter(m => {
      const hay = m.text || '';
      return caseSensitive ? hay.normalize('NFC').includes(q) : normalizeSearchText(hay).includes(q);
    }).map(m => m.id);
    idx = matches.length ? ((nextIdx % matches.length) + matches.length) % matches.length : 0;
    counter.textContent = matches.length ? (idx + 1) + ' / ' + matches.length : '0 件';
    if (matches.length) ctx.jumpToMessage(matches[idx]);
  }
  function step(delta) {
    if (!matches.length) return;
    idx = (idx + delta + matches.length) % matches.length;
    counter.textContent = (idx + 1) + ' / ' + matches.length;
    ctx.jumpToMessage(matches[idx]);
  }
  function closeFind() {
    bar.hidden = true;
    bar.replaceChildren();
    if (returnFocus?.isConnected && returnFocus !== document.body) returnFocus.focus();
  }
  bar.replaceChildren(icon('search', 14), input, caseBtn, counter,
    tool('前の一致', 'up', () => step(-1)),
    tool('次の一致', 'down', () => step(1)),
    tool('検索を閉じる', 'close', closeFind));
  input.focus();
}

function jumpToLastUser() {
  const last = thread().messages.findLast(m => m.role === 'user');
  if (!last) return notify('このスレッドにはまだ発言がありません。', true);
  ctx.jumpToMessage(last.id);
}

async function exportThreadToFile() {
  const t = thread();
  const path = await ask({
    title: '会話を Markdown ファイルとして提案',
    initial: 'notes/thread-' + t.id.slice(0, 8) + '.md',
    detail: '作業フォルダ内のパスを指定します。承認するまで書き込みません。',
    submit: '差分を確認'
  });
  if (!path || thread().id !== t.id) return;
  const md = '# ' + t.title + '\n\n' + t.messages.map(m =>
    '## ' + ({ user: 'あなた', assistant: 'TactixCore', system: '操作記録', note: 'メモ' })[m.role] + '\n\n' + m.text
  ).join('\n\n') + '\n';
  await action('draft', { path, text: md, sha: null });
  panel.open('changes', { change: thread().changes.at(-1).id });
}

function threadMenu() {
  const t = thread();
  const box = h('div', 'dialog-body');
  const close = modal('スレッドの操作', box);
  function option(label, symbol, fn, disabled) {
    box.append(choice(label, null, symbol, () => { close(); return fn(); }, disabled));
  }
  if (!t.archived) {
    option('名前を変更', 'edit', rename, !!t.running);
    option(t.pinned ? '固定を解除' : '上部に固定', 'pin', () => action('pin'), !!t.running);
    if (t.messages.length) option('新しいスレッドに分岐', 'fork', () => fork(t.messages.at(-1)));
  }
  if (state.rootPath) option('作業フォルダのパスをコピー', 'folder', () => copy(state.rootPath));
  option('スレッドのリンクをコピー', 'link', () => copy(location.origin + '/?thread=' + encodeURIComponent(t.id)));
  if (info.agents?.length) option('外部エージェントへ引き継ぐ（' + info.agents[0].name + ' など）', 'agent', () => handoffDialog(info.agents[0].id, thread().title));
  if (t.branch) option('専用作業ツリーを安全に削除', 'trash', removeWorktreeDialog, !!t.running);
  option('スレッドを比較', 'split', compare);
  option('スレッド内を検索', 'search', openFindBar);
  if (!t.archived) option('チェックリストにタスクを追加', 'check', addTaskDialog, !!t.running);
  if (t.messages.some(m => m.role === 'user')) option('最後の自分の発言へ移動', 'up', jumpToLastUser);
  option('会話を Markdown でコピー', 'copy', () => copy('# ' + t.title + '\n\n' +
    t.messages.map(m => '## ' + ({ user: 'あなた', assistant: 'TactixCore', system: '操作記録', note: 'メモ' })[m.role]
      + '\n\n' + m.text).join('\n\n')));
  option('会話を JSON でコピー', 'code', () => copy(JSON.stringify({
    schema: 'tactixcore-ade-thread/v1',
    title: t.title,
    repo: t.repo ?? info.project,
    branch: t.branch ?? null,
    tasks: t.tasks ?? [],
    messages: t.messages.map(({ annotation, ...m }) => annotation ? { ...m, hasAnnotation: true } : m)
  }, null, 2)));
  if (!t.archived && t.messages.length) option('会話を Markdown ファイルに保存', 'file', exportThreadToFile, !!t.running);
  option(t.archived ? '復元する' : 'アーカイブ', 'archive', () => action('archive'), !!t.running);
}

function copyActiveSurface() {
  const s = panel.current();
  const target = s.tab === 'files' && s.file?.path
    ? s.file.path
    : s.tab === 'changes' && (s.gitPath || thread().changes.find(c => c.id === s.change)?.path)
      ? (s.gitPath || thread().changes.find(c => c.id === s.change)?.path)
      : s.tab === 'changes' && s.prStatus?.pr?.url
        ? s.prStatus.pr.url
        : state.rootPath || info.project;
  if (target) copy(target);
}

function quickOpenFile() {
  const list = h('div', 'palette-list');
  const filter = h('input', { placeholder: 'ファイル名または path:line を入力…', 'aria-label': 'ファイル検索', autofocus: '', type: 'search' });
  const close = modal('ファイルを開く（Quick Open）', h('div', 'dialog-body', h('label', 'filter', icon('search'), filter), list), 'palette');
  let timer, seq = 0;
  const onDialogClose = () => {
    if ($('dialog').open) return;
    $('dialog').removeEventListener('close', onDialogClose);
    clearTimeout(timer);
    seq++;
  };
  $('dialog').addEventListener('close', onDialogClose);
  async function load() {
    const reqId = ++seq;
    const { pathQuery: q, line: jumpLine } = parseFileJumpQuery(filter.value);
    const { items } = await query('mention', { query: q });
    if (reqId !== seq || !filter.isConnected) return;
    let ranked = items;
    if (q) {
      const scored = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const score = rankFuzzyMatch(q, item.label || item.path);
        if (score !== null) scored.push({ item, score });
      }
      scored.sort((a, b) => b.score - a.score);
      ranked = scored.map(x => x.item);
    }
    const display = disambiguateFilePaths(ranked.slice(0, 15));
    list.replaceChildren(...(display.length ? display.map(item => h('button', {
      type: 'button',
      class: 'choice',
      onclick: async () => {
        close();
        if (item.repo) {
          const created = await api('create', { title: item.repo + ': ' + item.path, repo: item.repo });
          await switchTo(created.id);
        }
        const loaded = await query('file', { path: item.path });
        panel.open('files', { file: loaded, preview: jumpLine ? false : /\.mdx?$/i.test(item.path), draft: undefined, line: jumpLine });
      }
    }, icon('file', 16),
    h('div', '',
      h('b', 'truncate', item.duplicate ? item.name + (jumpLine ? ':' + jumpLine : '') : item.path + (jumpLine ? ':' + jumpLine : '')),
      item.detail && h('small', 'truncate', item.detail)),
    h('span', 'push'), icon('right', 13)))
      : [h('p', 'muted', '一致するファイルが見つかりません。')]));
  }
  filter.oninput = () => { clearTimeout(timer); timer = setTimeout(() => load().catch(showError), 100); };
  filter.onkeydown = e => {
    if (skipShortcut(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
  void load().catch(showError);
}

async function goToLineDialog() {
  const s = panel.current();
  if (s.tab !== 'files' || !s.file) {
    return notify('ファイルを開いた状態で指定行へ移動できます。', true);
  }
  const maxLines = s.file.text.split('\n').length;
  const raw = await ask({
    title: '指定行へ移動',
    placeholder: '1 〜 ' + maxLines.toLocaleString('ja-JP'),
    initial: s.line ? String(s.line) : '',
    detail: h('code', '', s.file.path + '（全 ' + maxLines.toLocaleString('ja-JP') + ' 行）'),
    submit: '移動'
  });
  if (raw == null) return;
  const line = clampLineNumber(raw, maxLines);
  if (!line) return notify('有効な行番号を入力してください。', true);
  panel.open('files', { file: s.file, preview: false, draft: undefined, line });
}

function shortcutsDialog() {
  const mod = apple ? '⌘' : 'Ctrl';
  const rows = [
    [mod + ' + K', 'クイックアクセス（スレッド・操作を検索）'],
    [mod + ' + P', 'ファイルを開く（Quick Open / 兄弟リポジトリ含む）'],
    [mod + ' + G', '指定行へ移動（Go to Line）'],
    [mod + ' + Shift + C', '表示中の作業パネルのパス / URL をコピー'],
    [apple ? '⌥ + N' : 'Alt + N', '新しいスレッドを作成'],
    [mod + ' + Shift + F', 'スレッド内のメッセージを検索'],
    ['Ctrl + `', '直前のスレッドと交互に切り替え'],
    [storageGet('localStorage', 'ade.sendKey') === 'mod-enter' ? mod + ' + Enter' : 'Enter', 'メッセージを送信（実行中はキューへ追加）'],
    ['1 〜 9', '選択ダイアログで項目を即選択'],
    ['?', 'このキーボードショートカット一覧を表示']
  ];
  modal('キーボードショートカット', h('div', 'dialog-body',
    h('table', 'usage-table',
      h('thead', '', h('tr', '', h('th', '', 'キー'), h('th', '', '操作'))),
      h('tbody', '', rows.map(([k, desc]) => h('tr', '', h('td', '', h('kbd', '', k)), h('td', '', desc)))))));
}

function settings() {
  const dark = theme() === 'dark';
  const modEnter = storageGet('localStorage', 'ade.sendKey') === 'mod-enter';
  const box = h('div', 'dialog-body');
  modal('ワークスペース設定', box);
  box.append(h('div', 'about', h('img', { src: '/mascot.png', width: 54, height: 54, alt: '' }),
    h('div', '', h('b', '', 'TactixCore Code'), h('small', '', 'v' + info.version + ' ・ ' + info.project))),
    choice(dark ? 'ライト表示にする' : 'ダーク表示にする', null, dark ? 'sun' : 'moon', () => {
      document.documentElement.dataset.theme = dark ? 'light' : 'dark';
      storageSet('localStorage', 'ade.theme', theme());
      settings();
    }),
    choice(modEnter ? '送信キー: ' + (apple ? '⌘' : 'Ctrl') + ' + Enter（Enter で改行）' : '送信キー: Enter（Shift + Enter で改行）',
      'クリックで送信ショートカットを切り替えます。', 'enter', () => {
        storageSet('localStorage', 'ade.sendKey', modEnter ? 'enter' : 'mod-enter');
        compose.render();
        settings();
      }),
    choice('キーボードショートカット一覧', '主な操作キーを確認します（? キーでも開けます）。', 'info', () => {
      $('dialog').close();
      shortcutsDialog();
    }),
    choice(broadcast() ? '画面共有マスクを OFF にする' : '画面共有マスク（Broadcast Mode）を ON にする',
      'チーム名・選手名・ローカルパス・費用・ウィンドウタイトルを伏せます。', broadcast() ? 'eyeOff' : 'eye', () => {
        toggleBroadcast();
        settings();
      }),
    h('h3', '', 'Strategy Navigator'),
    info.studio.enabled ? choice('dev のチームを開く', 'Studio の認証でチーム・試合・注釈を読み取ります。', 'team', () => {
      $('dialog').close(); panel.open('studio');
    }) : h('p', 'muted', 'この起動モードでは Studio に接続しません。通常起動でチームを開けます。'),
    h('h3', '', 'エージェント接続（OpenRouter）'),
    h('p', 'muted', (info.openRouterAvailable ?? info.providerAvailable) ? 'Pi（OpenRouter）を利用できます。送信時に使用するモデルと操作範囲を選択できます。'
      : 'OpenRouter を使う場合は、API キーをプロジェクトの外に保存し、次のコマンドで起動してください。'),
    !(info.openRouterAvailable ?? info.providerAvailable) ? h('pre', 'raw', 'tactixcore-code ade --key-file PATH') : h('small', 'muted', '認証・残高の確認は送信時です。'),
    h('h3', '', 'Vertex AI（Google Cloud）'),
    info.vertex?.available
      ? h('p', 'muted', '利用可能: ' + (info.vertex.project ? info.vertex.project + ' / ' : '') + info.vertex.location
        + '（' + (info.vertex.method === 'api_key' ? 'API キー' : info.vertex.method === 'service_account' ? 'サービスアカウント' : 'ADC') + '）')
      : h('div', '',
        h('p', 'muted', info.vertex?.reason || 'Vertex AI の認証が未設定です。端末でログイン後に「認証状態を再確認」を押してください。'),
        h('pre', 'raw', 'gcloud auth application-default login\ngcloud config set project <PROJECT_ID>')),
    button('Vertex AI の認証状態を再確認', 'refresh', async () => {
      await ctx.refreshVertex();
      settings();
    }, 'btn compact'),
    h('h3', '', '保存と権限'),
    state.rootPath ? button(state.rootPath, 'copy', () => copy(state.rootPath), 'choice') : h('p', 'muted', '専用ブランチを確認できません。'),
    h('p', 'muted', info.demo ? 'デモは一時フォルダを使います。サーバー終了時に変更やスレッドは破棄されます。'
      : '会話と差分はこの端末の Code プロファイルに保存します。変更案は承認後に反映します。分析は指定した作業領域に結果を保存します。'),
    h('p', 'muted', '起動リンクを知っている人は、この作業領域を操作できます。リンクは共有しないでください。'),
    h('p', 'muted', '⌘ / Ctrl + K　検索と操作　　Alt + N　新しいスレッド'));
}

function palette() {
  const list = h('div', 'palette-list');
  const filter = h('input', { placeholder: 'スレッドと操作を検索…', 'aria-label': 'スレッドと操作を検索', autofocus: '', type: 'search' });
  const close = modal('クイックアクセス', h('div', 'dialog-body', h('label', 'filter', icon('search'), filter), list), 'palette');
  // Include bilingual keywords & priority tie-breaking so queries like "model"
  // rank the right action first (earendil-works/pi #13398).
  const choices = [
    ...(info.studio.enabled ? [['Strategy Navigator　dev のチームと試合', 'team', () => panel.open('studio'), 'studio dev team match', 1]] : []),
    ['新しいスレッド', 'plus', newDialog, 'new thread', 1],
    ['ファイルを開く', 'folder', () => panel.open('files'), 'files open browse', 0],
    ['ファイルを素早く開く（Quick Open）', 'search', quickOpenFile, 'quick open file', 1],
    ['指定行へ移動（Go to Line）', 'right', goToLineDialog, 'go to line jump 行 移動', 0],
    ['変更を確認', 'diff', () => panel.open('changes'), 'changes diff git pr', 1],
    ['差分表示を切替（統合 / 並列）', 'split', () => {
      const next = storageGet('localStorage', 'ade.diffLayout') === 'split' ? 'unified' : 'split';
      storageSet('localStorage', 'ade.diffLayout', next);
      notify(next === 'split' ? '差分表示: 並列（サイドバイサイド）' : '差分表示: 統合');
      if (panel.current().tab === 'changes') panel.draw(true);
    }, 'diff split unified layout side by side 差分 並列 統合', 0],
    ['端末を開く', 'terminal', () => panel.open('terminal'), 'terminal shell command', 1],
    ['試合分析', 'chart', () => panel.open('analysis'), 'analysis pipeline report video skill 動画 分析 スキル', 0],
    ['シュートマップ', 'pitch', () => panel.open('pitch'), 'pitch court shot xg sport コート ピッチ スポーツ', 0],
    ['サンプル試合', 'ball', sample, 'sample demo match', 0],
    ['アーカイブを検索', 'archive', () => { archive = true; renderThreads(); }, 'archive search', 0],
    [thread().archived ? '現在のスレッドを復元' : '現在のスレッドをアーカイブ', thread().archived ? 'restore' : 'archive',
      () => action('archive'), 'archive restore delete close session thread アーカイブ 復元', 0],
    ['テストを実行', 'play', tests, 'test node run', 0],
    ['実行ログ', 'terminal', logDialog, 'log run history', 0],
    ['スレッドを比較', 'split', compare, 'compare split thread', 0],
    ['スレッド内を検索', 'search', openFindBar, 'find search message', 0],
    ['直前のスレッドに切り替え', 'back', switchToPrevious, 'previous back thread', 0],
    ['チェックリストにタスクを追加', 'check', addTaskDialog, 'todo task checklist', 0],
    ['キーボードショートカット一覧', 'info', shortcutsDialog, 'shortcuts keys help', 0],
    ['最後の自分の発言へ移動', 'up', jumpToLastUser, 'last user jump', 0],
    ['Skill の改善候補', 'layers', () => panel.open('changes', { reviews: true }), 'skill review candidate', 0],
    ['エージェントを選択', 'spark', ctx.models, 'model agent pi mode モデル', 2],
    ...(info.providerAvailable ? [['推論レベルを設定', 'activity', ctx.thinking, 'thinking reasoning effort level model 推論 思考 モデル', 1]] : []),
    ...(info.agents?.length ? [['外部エージェントへ引き継ぐ（' + info.agents[0].name + ' など）', 'agent', () => handoffDialog(info.agents[0].id, thread().title), 'handoff external codex claude orca opencode', 0]] : []),
    [broadcast() ? '画面共有マスクを OFF' : '画面共有マスク（Broadcast Mode）を ON', broadcast() ? 'eyeOff' : 'eye', toggleBroadcast, 'broadcast mask share privacy', 0],
    ['設定', 'settings', settings, 'settings theme dark light sendkey', 1],
    ...state.threads.map(t => {
      let label = t.title || '';
      if (t.studioTeam) label = label ? label + '　' + t.studioTeam : t.studioTeam;
      if (t.studioGame) label = label ? label + '　' + t.studioGame : t.studioGame;
      return [label, t.archived ? 'archive' : 'thread', () => switchTo(t.id), '', 0];
    })
  ];
  let selected = 0;
  function select(i) {
    selected = Math.max(0, Math.min(i, list.children.length - 1));
    [...list.children].forEach((item, index) => item.classList.toggle('active', index === selected));
    list.children[selected]?.scrollIntoView({ block: 'nearest' });
  }
  function draw() {
    const q = filter.value.trim();
    let filtered;
    if (q) {
      const scored = [];
      for (let i = 0; i < choices.length; i++) {
        const row = choices[i];
        const titleScore = rankFuzzyMatch(q, row[0]);
        const kwScore = row[3] ? rankFuzzyMatch(q, row[3]) : null;
        const base = titleScore !== null && kwScore !== null ? Math.max(titleScore, kwScore - 2)
          : titleScore !== null ? titleScore
            : kwScore !== null ? kwScore - 2
              : null;
        if (base !== null) scored.push({ row, score: base + (row[4] ?? 0) });
      }
      scored.sort((a, b) => b.score - a.score);
      filtered = new Array(scored.length);
      for (let i = 0; i < scored.length; i++) filtered[i] = scored[i].row;
    } else filtered = choices;
    list.replaceChildren(...(filtered.length
      ? filtered.map(([name, symbol, run]) => button(name, symbol, () => { close(); return run(); }, 'choice'))
      : [h('p', 'muted', '一致する項目が見つかりません。')]));
    select(0);
  }
  filter.oninput = draw;
  filter.onkeydown = e => {
    if (skipShortcut(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key.startsWith('Arrow') || e.key === 'Enter') {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); select(selected + (e.key === 'ArrowUp' ? -1 : 1)); }
      if (e.key === 'Enter') list.children[selected]?.click();
    }
  };
  draw();
}
function renderTop() {
  const t = thread();
  const hidden = narrow.matches ? view !== 'panel' : panelHidden;
  $('top').replaceChildren(tool('スレッド一覧を切り替え', 'sidebar', toggleSidebar),
    h('span', 'divider'), h('span', 'breadcrumb', t.repo || info.project), h('span', 'slash', '/'),
    h('h1', { class: 'truncate', title: t.title }, t.title), h('span', 'push'),
    ...(t.running ? [h('span', 'running-pill', h('i', 'live'), '実行中')] : []),
    broadcast()
      ? button('共有マスク ON', 'eyeOff', toggleBroadcast, 'broadcast-pill')
      : tool('画面共有マスク（Broadcast Mode）', 'eye', toggleBroadcast),
    tool('プロジェクトのテスト', 'play', tests, 'tool test-project', { disabled: !!t.running || t.archived }),
    tool('クイックアクセス', 'search', palette, 'tool mobile-tool'),
    tool(hidden ? '作業パネルを開く' : '作業パネルを閉じる', 'split', hidden ? showPanel : hidePanel, 'tool' + (hidden ? '' : ' active')),
    tool('スレッドの操作', 'more', threadMenu));
}

async function addTaskDialog() {
  const text = await ask({
    title: 'チェックリストにタスクを追加',
    placeholder: '例: 64分の右SBの絞りを映像で確認する',
    submit: '追加'
  });
  if (text) await action('taskAdd', { text });
}

let lastTasksSig = '';
function renderTasks() {
  const host = $('tasks-bar');
  if (!host) return;
  const tasks = thread().tasks ?? [];
  if (!tasks.length) {
    lastTasksSig = '';
    if (!host.hidden) host.hidden = true;
    if (host.childNodes.length) host.replaceChildren();
    return;
  }
  const t = thread();
  let doneCount = 0;
  let sig = `${t.id}\0${t.archived ? 1 : 0}\0${t.running ? 1 : 0}`;
  for (let i = 0; i < tasks.length; i++) {
    const item = tasks[i];
    if (item.done) doneCount++;
    sig += `\0${item.id}:${item.done ? 1 : 0}:${item.text}`;
  }
  if (sig === lastTasksSig && !host.hidden && host.childNodes.length) return;
  lastTasksSig = sig;
  host.hidden = false;
  const wasOpen = host.querySelector('details')?.open ?? true;
  host.replaceChildren(h('details', { class: 'tasks-strip', open: wasOpen ? '' : null },
    h('summary', '', icon('check', 13), h('b', '', 'チェックリスト'),
      h('span', 'count', doneCount + ' / ' + tasks.length),
      h('span', 'push'),
      !thread().archived && button('追加', 'plus', e => { e.preventDefault(); addTaskDialog(); }, 'text-btn')),
    h('div', 'tasks-list', tasks.map(item => h('div', 'task-row' + (item.done ? ' done' : ''),
      h('input', {
        type: 'checkbox',
        checked: item.done,
        disabled: thread().archived || !!thread().running,
        'aria-label': item.text,
        onchange: () => action('taskToggle', { taskId: item.id })
      }),
      h('span', 'task-text', item.text),
      !thread().archived && tool('削除', 'close', () => action('taskRemove', { taskId: item.id }), 'tool mini-sm', { disabled: !!thread().running }))))));
}

let lastLineageSig = '';
function renderLineage() {
  const bar = $('lineage');
  if (!bar) return;
  const t = thread();
  const hasSource = !!t.source && t.source !== t.id;
  const children = state.threads.filter(item => item.source === t.id && item.id !== t.id && !item.archived);
  if (!hasSource && !children.length) {
    lastLineageSig = '';
    if (!bar.hidden) bar.hidden = true;
    if (bar.childNodes.length) bar.replaceChildren();
    return;
  }
  const ancestors = [];
  if (hasSource) {
    const byId = new Map(state.threads.map(item => [item.id, item]));
    let cur = byId.get(t.source);
    const seen = new Set([t.id]);
    while (cur && !seen.has(cur.id) && ancestors.length < 4) {
      seen.add(cur.id);
      ancestors.unshift(cur);
      cur = cur.source ? byId.get(cur.source) : null;
    }
  }
  if (!ancestors.length && !children.length) {
    if (hasSource && t.sourceTitle) {
      const sig = `src\0${t.id}\0${t.branch || ''}\0${t.title}\0${t.sourceTitle}`;
      if (sig === lastLineageSig && !bar.hidden && bar.childNodes.length) return;
      lastLineageSig = sig;
      bar.hidden = false;
      bar.className = 'lineage-strip';
      bar.replaceChildren(
        h('span', 'muted', icon('fork', 13), ' 元のスレッド:'),
        h('span', 'lineage-node truncate', t.sourceTitle),
        icon('right', 12),
        h('span', 'lineage-node current truncate', icon(t.branch ? 'branch' : 'thread', 12), h('span', 'truncate', t.title))
      );
      return;
    }
    lastLineageSig = '';
    if (!bar.hidden) bar.hidden = true;
    if (bar.childNodes.length) bar.replaceChildren();
    return;
  }
  let sig = `lin\0${t.id}\0${t.branch || ''}\0${t.title}\0${children.length}`;
  for (let i = 0; i < ancestors.length; i++) {
    const a = ancestors[i];
    sig += `\0A:${a.id}:${a.studioTeam ? 1 : 0}:${a.branch ? 1 : 0}:${a.title}`;
  }
  for (let i = 0; i < Math.min(children.length, 4); i++) {
    const c = children[i];
    sig += `\0C:${c.id}:${c.branch ? 1 : 0}:${c.title}`;
  }
  if (sig === lastLineageSig && !bar.hidden && bar.childNodes.length) return;
  lastLineageSig = sig;
  bar.hidden = false;
  bar.className = 'lineage-strip';
  const nodes = [h('span', 'muted', icon('fork', 13), ' 系統:')];
  for (const a of ancestors) {
    nodes.push(h('button', { type: 'button', class: 'lineage-node truncate', title: a.title, onclick: () => switchTo(a.id) },
      icon(a.studioTeam ? 'team' : a.branch ? 'branch' : 'thread', 12), h('span', 'truncate', a.title)),
    icon('right', 12));
  }
  nodes.push(h('span', 'lineage-node current truncate', icon(t.branch ? 'branch' : 'thread', 12), h('span', 'truncate', t.title)));
  if (children.length) {
    nodes.push(icon('right', 12));
    for (const c of children.slice(0, 4)) {
      nodes.push(h('button', { type: 'button', class: 'lineage-node truncate', title: c.title, onclick: () => switchTo(c.id) },
        icon(c.branch ? 'branch' : 'thread', 12), h('span', 'truncate', c.title)));
    }
    if (children.length > 4) nodes.push(h('small', '', '+' + (children.length - 4)));
  }
  bar.replaceChildren(...nodes);
}

let lastBgSig = '';
function renderBgWork() {
  const host = $('bg-work');
  if (!host) return;
  const active = state.threads.filter(item => item.running);
  if (!active.length) {
    lastBgSig = '';
    if (host.childNodes.length) host.replaceChildren();
    return;
  }
  const curId = thread().id;
  const sig = curId + '|' + active.map(i => i.id + ':' + (i.title ?? '')).join('|');
  // Skip rebuilding the inline <details> on unchanged poll frames (hermes-agent #174195).
  if (sig === lastBgSig && host.childNodes.length) return;
  lastBgSig = sig;
  const wasOpen = host.querySelector('details')?.open ?? false;
  const details = h('details', { class: 'inline-bg-work', open: wasOpen ? '' : null },
    h('summary', '', h('span', 'spinner'), h('b', '', active.length + ' 件のバックグラウンド処理が進行中'),
      h('span', 'push'), h('small', '', 'インラインで詳細を確認'), icon('down', 13)),
    h('div', 'inline-bg-rows', active.map(item => h('div', 'inline-bg-row',
      icon(item.branch ? 'branch' : 'activity', 13),
      h('span', 'truncate', item.title),
      h('span', 'push'),
      item.id !== curId
        ? button('開く', 'right', () => switchTo(item.id), 'text-btn')
        : h('small', '', '表示中')))));
  host.replaceChildren(details);
}

let lastThreadsSig = '';
function renderThreads() {
  const curId = thread().id;
  const q = normalizeSearchText(threadQuery);
  const baseList = state.threads.filter(t => t.archived === archive);
  const list = baseList.filter(t => {
    if (!archive && threadGroup === 'dev' && !t.studioTeam) return false;
    if (!archive && threadGroup === 'worktree' && !t.branch) return false;
    if (q) {
      const hay = normalizeSearchText([t.title, t.studioTeam, t.studioGame, t.branch, t.repo].filter(Boolean).join(' '));
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sig = JSON.stringify([archive, threadGroup, q, curId, list.map(t => [t.id, t.revision, t.title, t.pinned, t.running, t.pending, t.studioTeam, t.studioGame, t.branch, t.repo, t.updated])]);
  // Avoid idle full-sidebar DOM repaints when poll data is unchanged (hermes-agent #174195).
  if (sig === lastThreadsSig && $('threads').childNodes.length) return;
  lastThreadsSig = sig;
  const byId = new Map(list.map(t => [t.id, t]));
  const childrenMap = new Map();
  const roots = [];
  for (const t of list) {
    if (!t.pinned && t.source && byId.has(t.source)) {
      const arr = childrenMap.get(t.source) ?? [];
      arr.push(t);
      childrenMap.set(t.source, arr);
    } else roots.push(t);
  }
  const ordered = [];
  const visit = (item, isChild) => {
    ordered.push([item, isChild]);
    for (const child of childrenMap.get(item.id) ?? []) visit(child, true);
  };
  for (const r of roots) visit(r, false);
  const tree = $('threads');
  const hasGroups = !archive && baseList.some(t => t.studioTeam || t.branch);
  const groupBar = hasGroups && h('div', 'sidebar-groups',
    [['all', 'すべて'], ['dev', 'dev'], ['worktree', 'worktree']].map(([key, label]) =>
      h('button', {
        type: 'button',
        class: 'group-pill' + (threadGroup === key ? ' active' : ''),
        onclick: () => { threadGroup = key; renderThreads(); }
      }, label)));
  const archiveSearch = archive && h('label', 'filter sidebar-search', icon('search', 14), h('input', {
    type: 'search',
    value: threadQuery,
    placeholder: 'アーカイブを検索…',
    'aria-label': 'アーカイブを検索',
    oninput: e => { threadQuery = e.target.value; renderThreads(); }
  }));
  tree.replaceChildren(h('div', 'section-heading', archive ? 'アーカイブ' : 'スレッド', h('span', 'count', list.length),
    h('span', 'push'), archive && button('戻る', 'back', () => { archive = false; threadQuery = ''; renderThreads(); }, 'text-btn')),
  groupBar,
  archiveSearch,
  ...ordered.map(([t, isChild]) => h('button', { class: 'thread-item' + (t.id === thread().id ? ' current' : '') + (isChild ? ' child-thread' : ''),
    title: t.title, 'aria-current': t.id === thread().id ? 'page' : null, onclick: () => switchTo(t.id) },
  t.running ? h('span', 'spinner') : icon(t.pinned ? 'pin' : t.branch ? 'branch' : t.studioTeam ? 'team' : 'thread', 15),
  h('span', 'truncate', t.title, (t.studioTeam || t.repo) && h('small', 'truncate', t.studioTeam ? t.studioTeam + ' ／ ' + t.studioGame : t.repo)),
  t.pending > 0 && h('span', { class: 'counter', title: '確認待ちの変更案' }, t.pending),
  h('small', '', t.running ? '実行中' : (Date.now() - t.updated < 86400000 ? time(t.updated) : new Date(t.updated).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }))))));
  if (!list.length) {
    tree.append(h('p', 'muted', archive && q ? '一致するアーカイブがありません。'
      : (!archive && threadGroup !== 'all') ? 'このフィルタに一致するスレッドはありません。'
      : 'スレッドがありません。'));
    // Offer one-click filter reset when a group/search filter hides all threads (orca #76655).
    if ((!archive && threadGroup !== 'all') || q) {
      tree.append(button('フィルタを解除', 'refresh', () => { threadGroup = 'all'; threadQuery = ''; renderThreads(); }, 'text-btn'));
    }
  }
  $('utility').replaceChildren(button('スレッドを比較', 'split', compare, 'nav-item'),
    button(archive ? 'スレッドに戻る' : 'アーカイブ', archive ? 'back' : 'archive',
    () => { archive = !archive; threadQuery = ''; renderThreads(); }, 'nav-item'), button('設定', 'settings', settings, 'nav-item'));
}
function usageDialog() {
  const t = thread();
  const rows = [];
  for (let i = 0; i < t.messages.length; i++) {
    const m = t.messages[i];
    if (!m.usage) continue;
    rows.push({
      turn: rows.length + 1,
      at: m.at,
      model: m.usage.model || m.model || 'Pi',
      input: m.usage.input ?? 0,
      output: m.usage.output ?? 0,
      usd: m.usage.usd ?? 0,
      elapsed: m.elapsed ?? 0
    });
  }
  const box = h('div', 'dialog-body');
  modal('トークン・費用の内訳', box);
  if (!rows.length) {
    box.append(h('p', 'muted', 'このスレッドにはまだ Pi の利用記録がありません。'));
    return;
  }
  box.append(h('table', 'usage-table',
    h('thead', '', h('tr', '', h('th', '', '#'), h('th', '', 'モデル'), h('th', 'num', '入力'), h('th', 'num', '出力'), h('th', 'num', '速度'), h('th', 'num', '費用'))),
    h('tbody', '', rows.map(r => {
      const tps = r.elapsed > 300 && r.output > 0 ? Math.round((r.output * 1000) / r.elapsed) + ' tok/s' : '—';
      return h('tr', '',
        h('td', 'num', r.turn),
        h('td', 'truncate', r.model.replace('openai/', '')),
        h('td', 'num', r.input.toLocaleString('ja-JP')),
        h('td', 'num', r.output.toLocaleString('ja-JP')),
        h('td', 'num', tps),
        h('td', 'num status-cost', '$' + r.usd.toFixed(4)));
    }))));
}

let lastStatusSig = '';
function renderStatus() {
  const t = thread();
  let jobCount = 0;
  for (let i = 0; i < state.threads.length; i++) if (state.threads[i].running) jobCount++;
  let totalInput = 0, totalOutput = 0, totalUsd = 0, inputMissing = 0, outputMissing = 0, costMissing = 0, usageCount = 0;
  const addUsage = u => {
    usageCount++;
    totalInput += u.input || 0;
    totalOutput += u.output || 0;
    totalUsd += u.usd || 0;
    inputMissing += u.inputMissing || 0;
    outputMissing += u.outputMissing || 0;
    costMissing += u.costMissing || 0;
  };
  let lastTimed = null;
  for (let i = 0; i < t.messages.length; i++) {
    const m = t.messages[i];
    if (!m.usage) continue;
    addUsage(m.usage);
    if (m.elapsed > 300 && m.usage.output > 0) lastTimed = m;
  }
  if (t.running?.usage) addUsage(t.running.usage);
  const liveElapsed = t.running?.usage ? Date.now() - t.running.at : 0;
  if (t.running?.usage && liveElapsed >= 300) lastTimed = { output: t.running.usage.output ?? 0, elapsed: liveElapsed };
  const tps = lastTimed ? Math.round(((lastTimed.usage?.output ?? lastTimed.output) * 1000) / lastTimed.elapsed) : 0;
  const branchLabel = t.branch ?? state.git?.branch ?? info.project;
  const sig = `${online ? 1 : 0}|${branchLabel}|${state.git ? 1 : 0}|${jobCount}|${t.storage?.pct ?? -1}|${t.storage?.bytes ?? -1}|${!!t.running ? 1 : 0}|${t.archived ? 1 : 0}|${tps}|${usageCount}|${totalInput}|${totalOutput}|${inputMissing}|${outputMissing}|${costMissing}|${totalUsd.toFixed(4)}|${info.version}`;
  // Skip rebuilding footer DOM on unchanged status frames (orca #77086).
  if (sig === lastStatusSig && $('status').childNodes.length) return;
  lastStatusSig = sig;
  $('status').replaceChildren(h('span', 'connected' + (online ? '' : ' down'), h('i'), online ? 'ローカル接続' : '再接続中'),
    button(t.branch ?? state.git?.branch ?? info.project, state.git ? 'branch' : 'folder',
      () => panel.open(state.git ? 'changes' : 'files'), 'footer-item'),
    button(jobCount ? jobCount + ' 件を実行中' : '実行ログ', 'terminal', logDialog, 'footer-item'),
    ...(t.storage?.pct >= 50 ? [button('容量 ' + t.storage.pct + '%', 'layers',
      () => ctx.sendLocal('/compact'),
      'footer-item ' + (t.storage.pct >= 80 ? 'storage-warn' : ''),
      { title: formatBytesJa(t.storage.bytes) + ' / ' + formatBytesJa(t.storage.limit) + '（クリックで /compact 圧縮）',
        disabled: !!t.running || t.archived })] : []),
    h('span', 'push'),
    ...(tps > 0 ? [h('span', 'num', tps.toLocaleString('ja-JP') + ' tok/s')] : []),
    ...(usageCount ? [button((totalInput + totalOutput).toLocaleString('ja-JP')
      + (inputMissing || outputMissing ? '+ tokens' : ' tokens'), null, usageDialog, 'footer-item num'),
      h('span', 'num status-cost', costMissing ? '費用未確定' : totalUsd > 0 && totalUsd < 0.0001
        ? '<$0.0001' : '$' + totalUsd.toFixed(4))] : []),
    h('span', 'status-version', 'v' + info.version));
}
function logDialog() {
  const box = h('div', 'dialog-body');
  const close = modal('実行ログ', box);
  const logs = thread().messages.flatMap(m => [
    ...(m.steps ?? []).map(s => [s.at || m.at, s.label, s.detail]),
    ...(m.failed || m.role === 'system' ? [[m.at, m.text, '']] : []),
    ...(m.usage ? [[m.at, m.model, m.usage.requests + ' リクエスト']] : [])
  ]);
  for (const t of state.threads.filter(t => t.running)) box.append(choice(t.title, '実行中', 'activity', () => { close(); return switchTo(t.id); }));
  box.append(h('h3', '', thread().title));
  if (!logs.length) box.append(h('p', 'muted', 'このスレッドの実行履歴はありません。'));
  for (const [at, label, detail] of logs.reverse()) box.append(h('div', 'log-entry', h('time', '', time(at)), label, h('small', '', detail)));
}
function renderTimeline(end, progress = false, reset = false) {
  const timelineEl = $('timeline');
  const near = timelineEl.scrollHeight - timelineEl.scrollTop - timelineEl.clientHeight < 100;
  const anchor = (!near && !end && !reset) ? captureScrollAnchor() : null;
  const active = progress && timelineEl.querySelector('.active-run');
  if (active) {
    const r = thread().running;
    const prevTimer = active.querySelector('#timer');
    const prevVerb = active.querySelector('.verbatim');
    // Reuse turn timing node when only streaming text changed (orca #74707).
    if (prevTimer && prevVerb && r?.text && active.dataset.runId === r.id && !active.querySelector('details')) {
      prevVerb.textContent = r.text;
    } else {
      const next = activeRun(r);
      if (r?.id) next.dataset.runId = r.id;
      if (active.querySelector('details[open]') && next.querySelector('details')) next.querySelector('details').open = true;
      active.replaceWith(next);
    }
  } else {
    const opened = reset ? [] : [...timelineEl.querySelectorAll('details')].map(d => d.open);
    $('messages').replaceChildren(...timeline(ctx));
    [...timelineEl.querySelectorAll('details')].forEach((d, i) => { if (i < opened.length) d.open = opened[i]; });
  }
  if (near || end) timelineEl.scrollTop = timelineEl.scrollHeight;
  else if (anchor) restoreScrollAnchor(anchor);
}
function render(end = false, change = false) {
  document.title = broadcast() ? 'TactixCore Code（画面共有モード）' : thread().title + ' · TactixCore Code';
  renderThreads(); renderTop(); renderLineage(); renderTasks(); renderBgWork(); renderStatus(); compose.render();
  renderTimeline(end, false, change);
  if (change || panel.current().tab !== 'files' || panel.current().draft === undefined) panel.draw(!change);
  else panel.navigation();
}

function setup() {
  const newThread = button('新しいスレッド', 'plus', newDialog, 'new-thread');
  newThread.append(h('kbd', '', apple ? '⌥ N' : 'Alt N'));
  $('new').append(newThread);
  if (info.studio.enabled) {
    const studio = button('Strategy Navigator', 'team', () => panel.open('studio'), 'nav-item nav-studio');
    studio.append(h('span', 'dev-badge', 'dev'));
    $('new').append(studio);
  }
  const search = button('検索・操作', 'search', palette, 'nav-item');
  search.append(h('kbd', '', apple ? '⌘ K' : 'Ctrl K'));
  $('search').append(search);
  $('project').append(h('button', {
    type: 'button', class: 'project-switch', title: info.relatedRepos?.length ? 'プロジェクトを切り替え' : info.project,
    onclick: projectSwitcher
  }, h('div', 'project-icon', icon(info.demo ? 'ball' : 'folder', 20)),
  h('div', 'project-label', h('b', 'truncate', info.project),
    h('small', '', info.demo ? 'デモワークスペース' : info.relatedRepos?.length ? 'マルチリポジトリ (' + (info.relatedRepos.length + 1) + ')' : 'ローカルプロジェクト'))));
  $('shade').onclick = toggleSidebar;
  // Keep ArrowUp/ArrowDown/Home/End focus inside the sidebar thread list (hermes-agent #173119).
  $('threads').addEventListener('keydown', e => {
    if (skipShortcut(e) || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    const items = [...$('threads').querySelectorAll('button.thread-item')];
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
        : e.key === 'ArrowDown' ? Math.min(items.length - 1, idx + 1)
          : Math.max(0, idx - 1);
    items[next].focus();
  });
  compact.addEventListener('change', () => { drawer = false; layout(); });
  narrow.addEventListener('change', () => { view = 'chat'; layout(); });
  document.addEventListener('keydown', e => {
    if (skipShortcut(e) || switching || $('dialog').open) return;
    // Match physical key codes alongside key characters for non-Latin layouts (t3code #62925).
    if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'k' || e.code === 'KeyK')) { e.preventDefault(); palette(); }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key.toLowerCase() === 'p' || e.code === 'KeyP')) { e.preventDefault(); quickOpenFile(); }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key.toLowerCase() === 'g' || e.code === 'KeyG')) { e.preventDefault(); void goToLineDialog(); }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key.toLowerCase() === 'c' || e.code === 'KeyC') && !window.getSelection()?.toString()) { e.preventDefault(); copyActiveSurface(); }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key.toLowerCase() === 'f' || e.code === 'KeyF')) { e.preventDefault(); openFindBar(); }
    if (e.key === '?' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) { e.preventDefault(); shortcutsDialog(); }
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Backquote' || e.key === '`')) { e.preventDefault(); switchToPrevious().catch(showError); }
    if (e.altKey && (e.code === 'KeyN' || e.key === 'n')) { e.preventDefault(); newDialog(); }
    if (e.key === 'Escape' && (drawer || narrow.matches)) chat();
  });
  $('dialog').onclick = e => {
    if (e.target !== $('dialog')) return;
    const r = $('dialog').getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $('dialog').close();
  };
  window.addEventListener('beforeunload', e => {
    if (compose.dirty() || panel.dirty()) { e.preventDefault(); e.returnValue = ''; }
  });
  // Reconcile Git/worktree state when returning to the window, throttled to once per 60s (orca #63808).
  window.addEventListener('focus', () => {
    if (document.hidden || switching || pending || Date.now() - lastGitSyncAt < 60_000) return;
    lastGitSyncAt = Date.now();
    void refresh(thread().id, true).catch(() => {});
  });
  setInterval(() => {
    if (!document.hidden && $('timer') && thread().running) $('timer').textContent = duration(Date.now() - thread().running.at);
  }, 1000);
}

async function boot() {
  const prior = requestedThread || storageGet('sessionStorage', 'ade.thread');
  try { info = await api('init', prior ? { id: prior } : {}); }
  catch (error) {
    if (error.status !== 404 || !prior) throw error;
    info = await api('init');
  }
  state = info;
  archive = thread().archived;
  $('boot').hidden = true;
  $('shell').hidden = false;
  panel = inspector(ctx);
  compose = composer(ctx);
  if (info.studio.landing && !prior) { panelHidden = false; if (narrow.matches) view = 'panel'; }
  setup();
  layout();
  render(false, true);
  if (thread().messages.length <= 2) $('timeline').scrollTop = 0;
  void listen();
}
boot().catch(error => {
  $('boot').lastElementChild.textContent = error.display ?? '起動できませんでした。ターミナルと接続を確認してください。';
});
