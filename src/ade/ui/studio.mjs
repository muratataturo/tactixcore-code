import { h, button, tool, ask, notify, time, skipShortcut } from './render.mjs';
import { icon } from './icons.mjs';
import { detailView } from './studio-detail.mjs';

const normalize = value => value.normalize('NFKC').toLocaleLowerCase('ja').trim();
const group = { own: '自チーム', enemy: '対戦相手', individual: '選手', other: '試合' };

function filterList({ search, state, placeholder, items, describe, render, toggle, blank }) {
  const results = h('div', 'sn-list');
  const count = h('small', { 'aria-live': 'polite' });
  // Pre-normalize searchable text once per list render instead of on every keystroke.
  const indexed = items.map(item => ({ item, hay: normalize(describe(item)) }));
  const field = h('input', { type: 'search', 'aria-label': placeholder, placeholder, value: state[search] ?? '',
    oninput: e => { state[search] = e.target.value; paint(); },
    onkeydown: e => {
      if (skipShortcut(e)) return;
      if (e.key === 'Escape' && e.target.value) {
        e.preventDefault();
        e.target.value = '';
        state[search] = '';
        paint();
      }
    } });
  const check = toggle && h('input', { type: 'checkbox', checked: !!state[toggle.key],
    onchange: e => { state[toggle.key] = e.target.checked; paint(); } });
  function paint() {
    const raw = normalize(field.value);
    const terms = raw ? raw.split(/\s+/) : null;
    const onlyToggled = !!check?.checked;
    const rows = [];
    for (let i = 0; i < indexed.length; i++) {
      const entry = indexed[i];
      if (onlyToggled && !toggle.test(entry.item)) continue;
      if (terms && !terms.every(q => entry.hay.includes(q))) continue;
      rows.push(entry.item);
    }
    count.textContent = rows.length + ' / ' + items.length + ' 件';
    let limit = 60;
    function more() {
      results.replaceChildren(...rows.slice(0, limit).map(render));
      if (!rows.length) results.append(h('p', 'sn-message', items.length ? '条件に合う項目がありません。' : blank));
      if (rows.length > limit) results.append(button('さらに表示', 'down', () => { limit += 60; more(); }, 'text-btn'));
    }
    more();
  }
  paint();
  return h('div', 'sn-catalog',
    h('label', 'sn-search', icon('search'), field),
    h('div', 'sn-filterbar', count, h('span', 'push'),
      check && h('label', '', check, toggle.label)), results);
}

function teamsView(nav, open) {
  const teams = [...nav.teams].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name, 'ja'));
  const seen = new Set(), repeated = new Set();
  let withGames = 0, totalGames = 0;
  for (const team of teams) {
    (seen.has(team.id) ? repeated : seen).add(team.id);
    if (team.games) { withGames++; totalGames += team.games; }
  }
  return h('div', '',
    h('div', 'sn-heading', h('h2', '', 'チームを選択'), h('span', 'push'), h('small', '', '読み取り専用')),
    h('div', 'sn-stats',
      stat('チーム', teams.length), stat('試合あり', withGames),
      stat('登録試合', totalGames)),
    filterList({ state: nav, search: 'teamSearch', placeholder: 'チーム名・IDで検索', items: teams,
      describe: t => [t.name, t.id, t.category, t.account].join(' '),
      toggle: { key: 'hasGames', label: '試合あり', test: t => t.games > 0 },
      blank: 'このアカウントで閲覧できるチームがありません。',
      render: t => h('button', { class: 'sn-team', onclick: () => open(t) },
        h('span', 'sn-crest' + (t.games ? ' active' : ''), icon('team', 19)),
        h('span', 'sn-label', h('b', 'truncate', t.name),
          h('small', 'truncate', [t.category, repeated.has(t.id) ? t.account + ' / ' + t.id : t.id].filter(Boolean).join(' ・ '))),
        h('span', 'push'), h('span', 'sn-total' + (t.games ? '' : ' muted'), t.games, ' 試合'), icon('right', 15))
    }));
}

function stat(label, n) {
  return h('div', '', h('small', '', label), h('strong', 'num', n));
}

function gamesView(nav, inspect, back) {
  const selection = nav.selection;
  const actions = h('div', 'sn-selection');
  function update() {
    actions.replaceChildren(
      h('span', 'num', selection.length + ' / 5'),
      button('解除', null, () => {
        selection.length = 0;
        root.querySelectorAll('.sn-pick input').forEach(input => { input.checked = false; });
        update();
      }, 'text-btn', { disabled: !selection.length }),
      h('span', 'push'), button(selection.length > 1 ? selection.length + '試合を比較' : '選んだ試合を開く',
        selection.length > 1 ? 'split' : 'right', () => inspect([...selection]), 'btn primary compact', { disabled: !selection.length }));
  }
  const root = h('div', '',
    h('button', { class: 'sn-back', onclick: back }, icon('back'), 'チーム一覧'),
    h('h2', 'sn-name', nav.team.name),
    h('small', 'sn-identity', nav.team.account + ' / ' + nav.team.id),
    h('p', 'sn-help', '試合名から詳細を開けます。比較する場合は、左のチェックで最大5試合を選びます。'),
    filterList({ state: nav, search: 'gameSearch', placeholder: '試合名・IDで検索', items: nav.games,
      describe: g => [g.name, g.id, g.workspace].join(' '),
      toggle: { key: 'hasVideos', label: '映像あり', test: g => g.videos > 0 },
      blank: 'このチームには閲覧できる試合がありません。',
      render: game => h('div', 'sn-game',
        h('label', 'sn-pick', h('input', { type: 'checkbox', checked: selection.includes(game.key),
          'aria-label': game.name + ' を比較対象に追加', onchange: e => {
            if (e.target.checked && selection.length >= 5) {
              e.target.checked = false;
              return notify('一度に比較できるのは5試合までです。', true);
            }
            if (e.target.checked) selection.push(game.key);
            else selection.splice(selection.indexOf(game.key), 1);
            update();
          } })),
        h('button', { class: 'sn-game-link', onclick: () => inspect([game.key]) },
          h('span', 'sn-label', h('b', 'truncate', game.name), h('small', 'truncate', group[game.kind], ' ・ ', game.id)),
          h('span', 'push'), h('span', 'sn-total', icon('video', 14), game.videos), icon('right', 15)))
    }), nav.games.length > 0 && actions);
  update();
  return root;
}

function signInView(login, reason) {
  return h('section', 'sn-connect', icon('shield', 28), h('h2', '', 'dev に接続'),
    h('p', 'muted', reason || 'Strategy Navigator で閲覧が許可されているチームと試合を表示します。'),
    button('dev にログイン', 'link', login, 'btn primary'),
    h('small', '', 'ブラウザで承認してください。チームの閲覧に Pi の設定は不要です。'),
    h('details', '', h('summary', '', 'ブラウザが開かない場合'),
      h('p', 'muted', 'ターミナルでログインした後、上の再読み込みを押してください。'),
      h('pre', 'raw', 'tactixcore-code studio login --environment dev')));
}

export function studioPanel(ctx, s, draw) {
  const owner = ctx.thread().id;
  const nav = s.library ??= { selection: [] };
  const visible = () => s.tab === 'studio' && owner === ctx.thread().id && nav === s.library;
  const query = (action, values) => ctx.query('studio', { action, ...values });
  const update = () => { if (visible()) draw(); };

  // A slow request may outlive its panel, a back action or a thread switch.
  async function load(page, task, retry) {
    const run = ++nav.generation;
    nav.page = 'loading';
    nav.loading = page;
    nav.error = null;
    nav.retry = retry;
    update();
    try {
      const result = await task();
      if (nav.generation !== run) return;
      Object.assign(nav, result);
      nav.page = result.page ?? page;
    } catch (error) {
      if (nav.generation !== run) return;
      nav.error = error.display ?? 'dev に接続できません。通信状況を確認してください。';
      const stale = ['STUDIO_LOGIN', 'STUDIO_CHANGED', 'STUDIO_DENIED', 'STUDIO_SIGN_IN'].includes(error.code);
      if (stale) clear();
      nav.page = ['STUDIO_LOGIN', 'STUDIO_SIGN_IN'].includes(error.code) ? 'connect' : 'error';
      if (stale) nav.retry = teams;
    }
    update();
  }
  function clear() {
    Object.assign(nav, { teams: null, team: null, games: null, selection: [], data: null, at: null });
  }
  function session(status) {
    if (nav.session !== undefined && nav.session !== status.generation) {
      Object.assign(nav, { teamSearch: '', gameSearch: '', hasGames: false, hasVideos: false });
    }
    nav.session = status.generation;
    if (status.generation >= ctx.info().studio.generation) Object.assign(ctx.info().studio, status);
  }
  function teams() {
    clear();
    return load('teams', async () => {
      const status = await query('status');
      session(status);
      if (status.signingIn) return { page: 'signingIn' };
      if (!status.connected) return { page: 'connect' };
      return query('teams');
    }, teams);
  }
  async function login() {
    if (!await ask({ title: 'dev にログインしますか？', submit: '認証を始める', detail: [
      h('p', '', 'Strategy Navigator の認証ページを開きます。チームと試合を読み取る権限だけをリクエストします。'),
      h('p', '', '認証情報はこの端末の Code に保存され、ターミナル版と共有されます。')
    ] }) || !visible()) return;
    await load('signingIn', async () => {
      session(await query('login', { confirm: true }));
      return { page: 'teams', ...await query('teams') };
    }, teams);
  }
  function games(team) {
    if (nav.team !== team) Object.assign(nav, { gameSearch: '', hasVideos: false });
    Object.assign(nav, { team, games: null, selection: [], data: null });
    return load('games', () => query('games', { team: team.key }), () => games(team));
  }
  function inspect(keys) {
    nav.keys = keys;
    nav.detail = {};
    return load('detail', async () => {
      const data = await query('inspect', { team: nav.team.key, games: keys });
      return { data, at: data.at };
    }, () => inspect(keys));
  }
  function back(page) {
    nav.generation++;
    nav.page = page;
    nav.data = null;
    if (page === 'teams') { nav.team = null; nav.games = null; }
    update();
  }
  function refresh() {
    if (nav.page === 'detail') return inspect(nav.keys);
    if (nav.page === 'games') return games(nav.team);
    return teams();
  }
  if (!nav.page) {
    nav.generation = 0;
    // Make the first loading state visible without starting a second request.
    nav.page = 'loading';
    queueMicrotask(teams);
  }
  const root = h('div', 'sn-view', h('div', 'sn-brand', icon('team', 18), h('b', '', 'Strategy Navigator'),
    h('span', 'dev-badge', 'dev'), h('span', 'push'), nav.at && h('small', '', time(nav.at)),
    tool('dev を再読み込み', 'refresh', refresh, 'tool', { disabled: nav.page === 'loading' })));
  const busy = nav.page === 'loading';
  if ((busy && nav.loading === 'signingIn') || nav.page === 'signingIn') {
    root.append(h('div', 'sn-connect', h('span', 'spinner'), h('b', '', 'ブラウザで承認してください'),
      h('p', 'muted', '認証後にチーム一覧を表示します。'),
      button('ログインを中止', 'close', async () => { await query('cancel'); await teams(); })));
  } else if (busy || nav.page === 'error') {
    const text = { games: '試合一覧を読み込み中', detail: '映像情報・注釈・分析履歴を照合中' };
    root.append(h('div', 'sn-connect', busy ? h('span', 'spinner') : icon('info', 20),
      h('p', { role: 'status' }, busy ? text[nav.loading] ?? 'チーム一覧を読み込み中' : nav.error),
      !busy && button('再試行', 'refresh', nav.retry),
      nav.games ? button('試合一覧に戻る', 'back', () => back('games'), 'text-btn')
        : nav.teams && button('チーム一覧に戻る', 'back', () => back('teams'), 'text-btn')));
  } else if (nav.page === 'connect') root.append(signInView(login, nav.error));
  else if (nav.page === 'teams') root.append(teamsView(nav, games));
  else if (nav.page === 'games') root.append(gamesView(nav, inspect, () => back('teams')));
  else if (nav.page === 'detail') root.append(detailView(ctx, s, nav, () => back('games'), refresh));
  return root;
}
