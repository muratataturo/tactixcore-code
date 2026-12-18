import { $, h, button, tool, time, ask, modal, notify, duration, showError, fail, copy } from './render.mjs';
import { icon } from './icons.mjs';
import { timeline, activeRun } from './timeline.mjs';
import { composer } from './composer.mjs';
import { inspector } from './inspector.mjs';

const token = location.hash.slice(1) || sessionStorage.getItem('ade.token');
if (location.hash) {
  history.replaceState(null, '', '/');
  sessionStorage.setItem('ade.token', token);
  sessionStorage.removeItem('ade.thread');
}
const narrow = matchMedia('(max-width: 760px)');
const compact = matchMedia('(max-width: 1080px)');
const apple = /Mac|iPhone|iPad/.test(navigator.platform);
const theme = () => document.documentElement.dataset.theme;
document.documentElement.dataset.theme = localStorage.getItem('ade.theme') === 'dark' ? 'dark' : 'light';

let info, state, panel, compose, online = true, switching, pending = false;
let archive = false, drawer = false, collapsed = localStorage.getItem('ade.sidebar') === 'closed';
let view = 'chat', panelHidden = localStorage.getItem('ade.panel') === 'closed';
const thread = () => state.thread;
const ctx = {
  thread, state: () => state, info: () => info, query, action, sample, settings, fork, stop, chat, showPanel, hidePanel, tests,
  open: (...args) => panel.open(...args),
  fill: value => compose.fill(value), attach: file => compose.attach(file), models: () => compose.modelDialog(),
  quote: (text, intent) => compose.quote(text, intent),
  startStudio: async (ticket, library) => {
    if (pending || switching) fail('前の操作の完了をお待ちください。');
    pending = true;
    try {
      const { id } = await api('studioStart', { ticket, confirm: true });
      await switchTo(id, true, { tab: 'studio', library });
      $('timeline').scrollTop = 0;
    } finally { pending = false; }
  },
  swap: async id => {
    const other = thread().id;
    await switchTo(id);
    if (thread().id === id) panel.open('compare', { other });
  },
  sendLocal: async prompt => { await action('send', { model: 'local', mode: 'ask', prompt }); chat(); }
};

async function api(op, input = {}) {
  if (!token) fail('ターミナルに表示された起動用リンクから開いてください。');
  const res = await fetch('/api/' + op, {
    method: 'POST', credentials: op === 'studio' && ['play', 'stop'].includes(input.action) ? 'same-origin' : 'omit',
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
    state.cursor = next.cursor;
    state.threads = next.threads;
    thread().running = next.running;
    renderThreads(); renderStatus();
    if (next.running) renderTimeline(false, true);
    if (panel.current().tab === 'compare') panel.draw(true);
    return;
  }
  const changed = next.thread.revision !== thread().revision;
  if (!git) { next.git = state.git; next.rootPath = state.rootPath; }
  if (changed) panel.invalidate(state.thread, next.thread);
  state = next;
  render(end);
}

async function listen() {
  while (true) {
    try {
      const response = await api('watch', { cursor: state.cursor });
      if (!online) {
        online = true;
        renderStatus();
        notify('接続が戻りました');
      }
      if (response.cursor !== state.cursor) {
        if (switching || pending) await new Promise(resolve => setTimeout(resolve, 100));
        else {
          await refresh(thread().id);
          await new Promise(resolve => setTimeout(resolve, 85));
        }
      }
    } catch (error) {
      if (online) { online = false; renderStatus(); }
      if (error.status === 403) {
        notify('ADE を再起動した場合は新しいリンクから開いてください。', true);
        return;
      }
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
  if (!narrow.matches) localStorage.setItem('ade.panel', 'open');
  layout();
}
function hidePanel() {
  view = 'chat';
  if (!narrow.matches) { panelHidden = true; localStorage.setItem('ade.panel', 'closed'); }
  layout();
}
function toggleSidebar() {
  if (compact.matches) drawer = !drawer;
  else {
    collapsed = !collapsed;
    localStorage.setItem('ade.sidebar', collapsed ? 'closed' : 'open');
  }
  layout();
}

async function switchTo(id, internal = false, viewState) {
  while (switching) await switching;
  if (pending && !internal) fail('処理が完了してからスレッドを切り替えてください。');
  // Disable controls bound to the old thread until the new snapshot arrives.
  // Sidebar navigation can still queue a comparison against the new thread.
  $('shell').setAttribute('aria-busy', 'true');
  $('panes').inert = $('top').inert = true;
  switching = api('state', { id, git: true });
  try {
    state = await switching;
    if (viewState) Object.assign(panel.current(), viewState);
    if (panel.current().library) await panel.checkStudio().catch(() => {});
    archive = thread().archived;
    sessionStorage.setItem('ade.thread', thread().id);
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

function workspaceDialog(title, run, intro, sampleOption) {
  const box = h('div', 'dialog-body');
  const close = modal(title, box);
  const branch = choice('専用の Git 作業ツリー', 'Git を確認中…', 'branch', null, true);
  box.append(h('p', 'muted', intro), choice('元のフォルダ', '承認した変更を ' + info.project + ' に反映',
    'folder', () => { close(); return run({}); }), branch);
  if (sampleOption) box.append(choice('サンプル試合', '架空のシュート記録をこのスレッドに読み込む', 'pitch', () => { close(); return sample(); }));
  api('main').then(({ head }) => {
    branch.replaceWith(choice('専用の Git 作業ツリー', head
      ? '元の HEAD ' + head.slice(0, 8) + ' からブランチを作成。未コミットの変更は含みません。'
      : 'コミットのある Git プロジェクトで利用できます。', 'branch', () => { close(); return run({ isolated: true, head }); }, !head));
  }).catch(showError);
}
function newDialog() { workspaceDialog('新しいスレッド', create, '作業するフォルダを選んでください。', true); }
function choice(label, detail, symbol, run, disabled = false) {
  return h('button', { class: 'choice', disabled, onclick: run }, icon(symbol, 18),
    h('div', '', h('b', 'truncate', label), detail && h('small', '', detail)), h('span', 'push'), icon('right', 14));
}

function fork(m, develop = false) {
  const id = thread().id;
  workspaceDialog(develop ? '開発スレッドへ引き継ぐ' : 'ここから分岐', async options => {
    if (thread().id !== id) return;
    const result = await action('fork', { message: m.id, ...options });
    await switchTo(result.id);
    if (develop && thread().id === result.id) {
      const note = m.report ? '分析の実行記録 ' + m.report.run_sha256 + '\n' + m.report.directory : m.text;
      compose.quote(note, 'この結果を再現するテストと、分析ロジックの改善案を作成してください。');
      if (!narrow.matches) panel.open('files');
    }
  }, 'この発言までの会話を引き継ぎます。ファイルの状態は戻さず、未承認の変更案と実行権限はコピーしません。' +
    (develop ? '依頼は下書きに入ります。内容を確認してから送信できます。' : ''));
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
  option('スレッドを比較', 'split', compare);
  option('会話を Markdown でコピー', 'copy', () => copy('# ' + t.title + '\n\n' +
    t.messages.map(m => '## ' + ({ user: 'あなた', assistant: 'TactixCore', system: '操作記録', note: 'メモ' })[m.role]
      + '\n\n' + m.text).join('\n\n')));
  option(t.archived ? '復元する' : 'アーカイブ', 'archive', () => action('archive'), !!t.running);
}

function settings() {
  const dark = theme() === 'dark';
  const box = h('div', 'dialog-body');
  modal('ワークスペース設定', box);
  box.append(h('div', 'about', h('img', { src: '/mascot.png', width: 54, height: 54, alt: '' }),
    h('div', '', h('b', '', 'TactixCore Code'), h('small', '', 'v' + info.version + ' ・ ' + info.project))),
    choice(dark ? 'ライト表示にする' : 'ダーク表示にする', null, dark ? 'sun' : 'moon', () => {
      document.documentElement.dataset.theme = dark ? 'light' : 'dark';
      localStorage.setItem('ade.theme', theme());
      settings();
    }),
    h('h3', '', 'Strategy Navigator'),
    info.studio.enabled ? choice('dev のチームを開く', 'Studio の認証でチーム・試合・注釈を読み取ります。', 'team', () => {
      $('dialog').close(); panel.open('studio');
    }) : h('p', 'muted', 'この起動モードでは Studio に接続しません。通常起動でチームを開けます。'),
    h('h3', '', 'エージェント接続'),
    h('p', 'muted', info.providerAvailable ? 'Pi を利用できます。送信時に使用するモデルと操作範囲を選択できます。'
      : 'Pi を使う場合は、OpenRouter キーをプロジェクトの外に保存し、次のコマンドで起動してください。'),
    !info.providerAvailable ? h('pre', 'raw', 'tactixcore-code ade --key-file PATH') : h('small', 'muted', '認証・残高の確認は送信時です。'),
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
  const choices = [
    ...(info.studio.enabled ? [['Strategy Navigator　dev のチームと試合', 'team', () => panel.open('studio')]] : []),
    ['新しいスレッド', 'plus', newDialog], ['ファイルを開く', 'folder', () => panel.open('files')],
    ['変更を確認', 'diff', () => panel.open('changes')], ['試合分析', 'chart', () => panel.open('analysis')],
    ['シュートマップ', 'pitch', () => panel.open('pitch')], ['サンプル試合', 'ball', sample],
    ['テストを実行', 'play', tests], ['実行ログ', 'terminal', logDialog],
    ['スレッドを比較', 'split', compare],
    ['Skill の改善候補', 'layers', () => panel.open('changes', { reviews: true })],
    ['エージェントを選択', 'spark', ctx.models], ['設定', 'settings', settings],
    ...state.threads.map(t => [[t.title, t.studioTeam, t.studioGame].filter(Boolean).join('　'), t.archived ? 'archive' : 'thread', () => switchTo(t.id)])
  ];
  let selected = 0;
  function select(i) {
    selected = Math.max(0, Math.min(i, list.children.length - 1));
    [...list.children].forEach((item, index) => item.classList.toggle('active', index === selected));
    list.children[selected]?.scrollIntoView({ block: 'nearest' });
  }
  function draw() {
    const filtered = choices.filter(([name]) => name.toLowerCase().includes(filter.value.trim().toLowerCase()));
    list.replaceChildren(...filtered.map(([name, symbol, run]) =>
      button(name, symbol, () => { close(); return run(); }, 'choice')));
    select(0);
  }
  filter.oninput = draw;
  filter.onkeydown = e => {
    if (e.isComposing) return;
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
    h('span', 'divider'), h('span', 'breadcrumb', info.project), h('span', 'slash', '/'),
    h('h1', { class: 'truncate', title: t.title }, t.title), h('span', 'push'),
    ...(t.running ? [h('span', 'running-pill', h('i', 'live'), '実行中')] : []),
    tool('プロジェクトのテスト', 'play', tests, 'tool test-project', { disabled: !!t.running || t.archived }),
    tool('クイックアクセス', 'search', palette, 'tool mobile-tool'),
    tool(hidden ? '作業パネルを開く' : '作業パネルを閉じる', 'split', hidden ? showPanel : hidePanel, 'tool' + (hidden ? '' : ' active')),
    tool('スレッドの操作', 'more', threadMenu));
}

function renderThreads() {
  const list = state.threads.filter(t => t.archived === archive);
  const tree = $('threads');
  tree.replaceChildren(h('div', 'section-heading', archive ? 'アーカイブ' : 'スレッド', h('span', 'count', list.length),
    h('span', 'push'), archive && button('戻る', 'back', () => { archive = false; renderThreads(); }, 'text-btn')),
  ...list.map(t => h('button', { class: 'thread-item' + (t.id === thread().id ? ' current' : ''),
    title: t.title, 'aria-current': t.id === thread().id ? 'page' : null, onclick: () => switchTo(t.id) },
  t.running ? h('span', 'spinner') : icon(t.pinned ? 'pin' : t.branch ? 'branch' : t.studioTeam ? 'team' : 'thread', 15),
  h('span', 'truncate', t.title, t.studioTeam && h('small', 'truncate', t.studioTeam + ' ／ ' + t.studioGame)),
  t.pending > 0 && h('span', { class: 'counter', title: '確認待ちの変更案' }, t.pending),
  h('small', '', t.running ? '実行中' : (Date.now() - t.updated < 86400000 ? time(t.updated) : new Date(t.updated).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }))))));
  if (!list.length) tree.append(h('p', 'muted', 'スレッドがありません。'));
  $('utility').replaceChildren(button('スレッドを比較', 'split', compare, 'nav-item'),
    button(archive ? 'スレッドに戻る' : 'アーカイブ', archive ? 'back' : 'archive',
    () => { archive = !archive; renderThreads(); }, 'nav-item'), button('設定', 'settings', settings, 'nav-item'));
}
function renderStatus() {
  const t = thread();
  const jobs = state.threads.filter(i => i.running);
  const usage = t.messages.filter(m => m.usage).map(m => m.usage);
  if (t.running?.usage) usage.push(t.running.usage);
  const total = key => usage.reduce((n, u) => n + (u[key] || 0), 0);
  $('status').replaceChildren(h('span', 'connected' + (online ? '' : ' down'), h('i'), online ? 'ローカル接続' : '再接続中'),
    button(t.branch ?? state.git?.branch ?? info.project, state.git ? 'branch' : 'folder',
      () => panel.open(state.git ? 'changes' : 'files'), 'footer-item'),
    button(jobs.length ? jobs.length + ' 件を実行中' : '実行ログ', 'terminal', logDialog, 'footer-item'),
    h('span', 'push'),
    ...(usage.length ? [h('span', 'num', (total('input') + total('output')).toLocaleString()
      + (total('inputMissing') || total('outputMissing') ? '+ tokens' : ' tokens')),
      h('span', 'num', total('costMissing') ? '費用未確定' : total('usd') > 0 && total('usd') < 0.0001
        ? '<$0.0001' : '$' + total('usd').toFixed(4))] : []),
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
  const active = progress && timelineEl.querySelector('.active-run');
  if (active) {
    const next = activeRun(thread().running);
    if (active.querySelector('details[open]') && next.querySelector('details')) next.querySelector('details').open = true;
    active.replaceWith(next);
  } else {
    const opened = reset ? [] : [...timelineEl.querySelectorAll('details')].map(d => d.open);
    $('messages').replaceChildren(...timeline(ctx));
    [...timelineEl.querySelectorAll('details')].forEach((d, i) => { if (i < opened.length) d.open = opened[i]; });
  }
  if (near || end) timelineEl.scrollTop = timelineEl.scrollHeight;
}
function render(end = false, change = false) {
  document.title = thread().title + ' · TactixCore Code';
  renderThreads(); renderTop(); renderStatus(); compose.render();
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
  $('project').append(h('div', 'project-icon', icon(info.demo ? 'ball' : 'folder', 20)),
    h('div', 'project-label', h('b', 'truncate', info.project), h('small', '', info.demo ? 'デモワークスペース' : 'ローカルプロジェクト')));
  $('shade').onclick = toggleSidebar;
  compact.addEventListener('change', () => { drawer = false; layout(); });
  narrow.addEventListener('change', () => { view = 'chat'; layout(); });
  document.addEventListener('keydown', e => {
    if (e.isComposing || switching || $('dialog').open) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); }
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
  setInterval(() => {
    if ($('timer') && thread().running) $('timer').textContent = duration(Date.now() - thread().running.at);
  }, 1000);
}

async function boot() {
  const prior = sessionStorage.getItem('ade.thread');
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
