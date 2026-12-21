import { $, h, button, ask, modal, notify, select } from './render.mjs';
import { icon } from './icons.mjs';

function clock(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
function size(bytes) {
  if (!bytes) return '';
  const large = bytes >= 1024 ** 3;
  return (bytes / (large ? 1024 ** 3 : 1024 ** 2)).toFixed(1) + (large ? ' GiB' : ' MiB');
}

function reviewVideo(ctx, team, game, video, events, chosen) {
  const player = h('video', { controls: '', playsinline: '', preload: 'metadata', controlslist: 'nodownload',
    'aria-label': '試合映像', hidden: true });
  const note = h('p', { class: 'muted', role: 'status' }, '映像を選択してください。');
  const stop = handle => ctx.query('studio', { action: 'stop', handle }).catch(() => null);
  let link, grant, current = chosen, generation = 0;
  function release() {
    generation++;
    player.pause();
    player.hidden = true;
    player.onerror = player.onloadedmetadata = null;
    player.removeAttribute('src');
    player.load();
    if (link) URL.revokeObjectURL(link);
    if (grant) stop(grant);
    link = grant = undefined;
    stream.disabled = false;
  }
  function seek(event) {
    current = event;
    if (!event) return;
    if (player.readyState >= 1) {
      if (!Number.isFinite(player.duration)) {
        note.textContent = '映像の長さを確認しています…';
        return;
      }
      if (event.start >= player.duration) {
        note.textContent = 'この注釈は映像の長さを超えています。';
        return;
      }
      player.currentTime = event.start;
      player.pause();
    }
    note.textContent = clock(event.start) + ' – ' + clock(event.end) + '　' + event.phase
      + (link || grant ? '' : ' ・ 対象の動画を選択してください。');
  }
  function load(src) {
    const run = generation;
    note.textContent = '映像を読み込んでいます…';
    player.onloadedmetadata = () => {
      if (run !== generation) return;
      player.hidden = false;
      if (current) seek(current);
      else note.textContent = '時刻を選んで映像と照合できます。';
    };
    player.onerror = () => {
      if (run !== generation) return;
      const failedGrant = grant;
      grant = undefined;
      release();
      const expected = generation;
      note.textContent = '映像を再生できません。接続やファイル形式を確認して読み込み直してください。';
      if (failedGrant) {
        stop(failedGrant).then(res => {
          const message = res?.error?.message;
          if (typeof message === 'string' && message && expected === generation && player.isConnected && $('dialog').open) {
            note.textContent = message;
          }
        });
      }
    };
    player.src = src;
  }
  const stream = button('dev の映像を読み込む', 'play', async () => {
    release();
    const run = generation;
    input.value = '';
    stream.disabled = true;
    note.textContent = 'dev の映像を照合しています…';
    try {
      const { handle } = await ctx.query('studio', { action: 'play', team: team.key, game: game.key,
        video: video.playback, confirm: true });
      if (generation !== run || !player.isConnected || !$('dialog').open) return stop(handle);
      grant = handle;
      load('/studio-media/' + handle);
    } catch (error) {
      if (generation !== run) return;
      stream.disabled = false;
      note.textContent = error.display ?? '映像を取得できません。試合を再読み込みしてください。';
    }
  }, 'btn primary');
  const input = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime', 'aria-label': '手元の動画ファイル',
    onchange: () => {
      const file = input.files[0];
      if (!file) return;
      input.value = '';
      release();
      if (video.bytes && video.bytes !== file.size) {
        note.textContent = '登録された映像とファイルサイズが違います。元の映像を選んでください。';
        return;
      }
      link = URL.createObjectURL(file);
      load(link);
    } });
  const clips = h('div', 'sn-clips');
  let count = 0;
  function more() {
    const next = events.slice(count, count + 50);
    count += next.length;
    clips.append(...next.map(e => button(clock(e.start) + '　' + e.phase, 'play', () => seek(e), 'choice')));
    if (events.length > count) clips.append(button('さらに表示', 'down', e => { e.currentTarget.remove(); more(); }, 'text-btn'));
  }
  more();
  modal('映像と注釈を照合', h('div', 'dialog-body sn-video', h('b', '', video.name),
    video.playback ? h('div', 'sn-stream',
      h('small', '', 'dev の転送枠を使います。再生に応じて映像を分割して取得します。ADE は動画ファイルを保存しません。'),
      stream) : h('small', '', 'この映像は dev から再生できません。手元の元動画で確認できます。'),
    h('label', 'sn-file', '手元の動画を使う（外部送信なし）', input), note, player, clips));
  if (current) seek(current);
  $('dialog').addEventListener('close', release, { once: true });
}

function phaseBars(row) {
  if (!row.totals) return unavailable('注釈');
  if (!row.events.items.length) return h('p', 'sn-message', '登録済みの注釈はありません。');
  return h('div', 'sn-bars', h('div', 'sn-heading', h('h3', '', '局面の内訳'), h('span', 'push'),
    h('small', '', '注釈 ', row.events.items.length, ' 件')),
  row.totals.phases.map(({ name, count }) => h('div', 'sn-bar',
    h('span', '', name), h('progress', { value: count, max: row.events.items.length, 'aria-label': name }),
    h('b', 'num', count))),
  h('div', 'sn-breakdown', row.totals.outcomes.map(v => h('span', '', v.name, ' ', v.count)),
    row.totals.plays.map(v => h('span', '', v.name, ' ', v.count))));
}

const unavailable = label => h('div', 'callout', label + 'を取得できませんでした。再読み込みをお試しください。');
function annotations(row, state, review) {
  if (!row.events) return unavailable('注釈');
  const { items, revision } = row.events;
  if (!items.length) return h('small', 'sn-help', '注釈を追加する場合は Strategy Navigator を使ってください。');
  const clips = h('div', 'sn-clips');
  const filters = h('div', 'sn-filterbar');
  const filter = (key, name, options) => select(name, [{ value: '', text: name }, ...options], state[key] ?? '', value => {
    state[key] = value;
    paint();
  });
  const videos = row.videos ?? [];
  const ids = [...new Set(items.map(e => e.video))];
  const label = id => videos.find(v => v.id === id)?.name ?? '映像 ' + (ids.indexOf(id) + 1);
  filters.append(filter('phase', '全局面', row.totals.phases.map(({ name }) => ({ value: name, text: name }))),
    filter('video', '全映像', ids.map(id => ({ value: id, text: label(id) }))));
  function paint() {
    const rows = items.filter(e => (!state.phase || e.phase === state.phase) && (!state.video || e.video === state.video));
    clips.replaceChildren(h('small', 'sn-caption', rows.length, ' 件', revision === null ? '' : ' ・ 注釈版 ' + revision));
    let limit = 0;
    function more() {
      for (const part of rows.slice(limit, limit + 40)) {
        const video = videos.find(v => v.id === part.video);
        const name = label(part.video);
        const title = [part.phase, part.outcome, part.play].filter(Boolean).join(' ・ ');
        const open = video && (() => review(video, items.filter(e => e.video === part.video), part));
        clips.append(h(video ? 'button' : 'div', { class: 'sn-event', onclick: open,
          title: video ? '映像と照合　' + name : null },
        h('span', 'sn-time', clock(part.start), h('small', '', clock(part.end))),
        h('span', 'sn-label', h('b', '', title), h('small', 'truncate', name)), h('span', 'push'),
        video && icon('play', 14)));
      }
      limit += 40;
      if (rows.length > limit) clips.append(button('さらに表示', 'down', e => { e.currentTarget.remove(); more(); }, 'text-btn'));
    }
    more();
  }
  paint();
  return h('div', '', filters, clips);
}

function videoList(row, state, review) {
  if (!row.videos) return unavailable('映像情報');
  if (!row.videos.length) return h('p', 'sn-message', '登録された映像はありません。');
  return h('div', 'sn-clips', h('small', 'sn-caption', 'dev の映像は「映像と照合」で読み込みを選んだときに取得します。'),
    row.videos.map(v => {
      const events = row.events?.items.filter(e => e.video === v.id) ?? [];
      return h('div', 'sn-event', icon('video', 18), h('span', 'sn-label', h('b', '', v.name),
        h('small', '', [clock(v.seconds), v.dimensions, size(v.bytes)].filter(Boolean).join(' ・ '))),
      h('span', 'push'), button('映像と照合', 'play', () => review(v, events), 'text-btn'));
    }));
}

function historyView(row) {
  if (!row.history) return unavailable('分析履歴');
  if (!row.history.count) return h('p', 'sn-message', '分析履歴はありません。');
  const status = new Map([['completed', '完了'], ['succeeded', '成功'], ['failed', '失敗'],
    ['queued', '待機中'], ['running', '実行中'], ['canceled', '中止'], ['cancelled', '中止']]);
  return h('div', 'sn-clips',
    h('small', 'sn-caption', row.history.count + ' 件中 ' + row.history.jobs.length + ' 件を表示 ・ 生成物の本文は取得しません。'),
    row.history.jobs.map(job => h('div', 'sn-event', icon('activity'), h('span', 'sn-label',
      h('b', '', job.kind), h('small', '', job.created ? new Date(job.created).toLocaleString('ja-JP') : '日時不明')),
    h('span', 'push'), h('span', 'badge', status.get(job.status) ?? job.status))));
}

function compare(rows, choose) {
  const labels = [...new Set(rows.flatMap(r => r.totals?.phases.map(p => p.name) ?? []))];
  const cell = (r, key) => {
    if (!r.events) return '—';
    return key ? r.totals.phases.find(p => p.name === key)?.count ?? 0 : r.events.items.length;
  };
  return h('div', 'sn-compare', h('h3', '', '試合別の注釈数'),
    h('table', '', h('thead', '', h('tr', '', h('th', '', '局面'), rows.map((r, i) =>
      h('th', '', h('button', { title: r.game.name, onclick: () => choose(i) }, '試合' + (i + 1)))))),
    h('tbody', '', [null, ...labels].map(key => h('tr', '', h('th', { scope: 'row' }, key ?? '注釈合計'),
      rows.map(r => h('td', 'num', cell(r, key))))))),
    h('small', 'sn-caption', '選択順に表示 ・ — は取得不可。注釈数は試合全体での発生回数と異なることがあります。'));
}

export function detailView(ctx, s, nav, back, refresh) {
  const { data, team, detail } = nav;
  const { rows, ticket, summary } = data;
  const body = h('div', 'sn-body');
  const group = h('div', 'sn-choices');
  const fresh = () => nav.data === data && body.isConnected;
  async function openThread() {
    const yes = await ask({ title: '試合集計をスレッドで開きますか？', submit: '集計を保存して開く', detail: [
      h('p', '', 'チーム名、試合名、次の集計をこの端末の履歴に保存します。元の動画や注釈本文は保存しません。'),
      h('b', '', team.name), rows.map((r, i) => h('div', '', '試合 ' + (i + 1) + '　' + r.game.name)),
      h('pre', 'raw', summary),
      h('p', '', 'この操作で Pi への送信は行いません。必要なときに集計内容を確認してから送信できます。')
    ] });
    if (!yes || !fresh()) return;
    try {
      const library = { ...nav, selection: [...nav.selection], data: { ...data, ticket: null },
        detail: { ...detail }, retry: null };
      await ctx.startStudio(ticket, library);
      data.ticket = null;
    } catch (error) {
      if (error.code !== 'STUDIO_CHANGED') throw error;
      notify('選択の有効期限が切れました。データを再取得します。内容を再確認してください。', true);
      if (fresh()) refresh();
    }
  }
  async function startVideoReview(row) {
    const targetVideo = row.videos?.find(v => v.playback);
    if (!targetVideo || !fresh()) return;
    const registryList = Array.isArray(ctx.info().videoSkills) && ctx.info().videoSkills.length
      ? ctx.info().videoSkills
      : [
        { id: 'own-team-match-review', sport: 'soccer', mode: 'own', shortLabel: '自チーム分析', defaultForKinds: ['own', 'other'], fields: ['teamName', 'ownKit', 'opponentName', 'opponentKit'] },
        { id: 'opponent-scouting-gameplan', sport: 'soccer', mode: 'opponent', shortLabel: '敵チーム分析・スカウティング', defaultForKinds: ['enemy'], fields: ['teamName', 'ownKit', 'opponentName', 'opponentKit'] },
        { id: 'player-individual-analysis', sport: 'soccer', mode: 'player', shortLabel: '選手個人分析', defaultForKinds: ['individual'], fields: ['teamName', 'ownKit', 'opponentName', 'opponentKit', 'playerName', 'playerKit'] },
        { id: 'coach-training-review', sport: 'soccer', mode: 'coach', shortLabel: 'コーチ練習レビュー', defaultForKinds: [], fields: ['teamName', 'ownKit'] }
      ];
    const sportProfiles = Array.isArray(ctx.info().sportProfiles) ? ctx.info().sportProfiles : [];
    const sportLabel = id => sportProfiles.find(p => p.id === id)?.label ?? id;
    const defaultSkill = (registryList.find(s => Array.isArray(s.defaultForKinds) && s.defaultForKinds.includes(row.game.kind))
      ?? registryList[0]).id;
    const skillSel = select('分析スキル', registryList.map(s => ({
      value: s.id,
      text: (s.shortLabel || s.label || s.id) + (s.custom ? '（' + sportLabel(s.sport) + '・カスタム）' : '（' + s.id + '）')
    })), defaultSkill, () => syncFields());
    const teamNameIn = h('input', { type: 'text', value: team.name, maxlength: 80, placeholder: '自チーム名' });
    const ownKitIn = h('input', { type: 'text', value: '', maxlength: 120, placeholder: '例: 青・水色ユニフォーム（必須推奨）' });
    const oppNameIn = h('input', { type: 'text', value: '', maxlength: 80, placeholder: '例: 対戦相手名（任意）' });
    const oppKitIn = h('input', { type: 'text', value: '', maxlength: 120, placeholder: '例: 緑・白ユニフォーム（任意）' });
    const playerNameIn = h('input', { type: 'text', value: '', maxlength: 80, placeholder: '例: 青10番・選手名' });
    const playerKitIn = h('input', { type: 'text', value: '', maxlength: 120, placeholder: '例: 青ユニフォーム / 背番号10 / スパイク特徴' });
    const playerNameRow = h('label', '', '対象選手名・背番号', playerNameIn);
    const playerKitRow = h('label', '', '対象選手のユニフォーム・識別特徴', playerKitIn);
    const oppNameRow = h('label', '', '相手チーム名', oppNameIn);
    const oppKitRow = h('label', '', '相手ユニフォーム色', oppKitIn);
    const syncFields = () => {
      const chosen = registryList.find(s => s.id === skillSel.value) ?? registryList[0];
      const fset = new Set(Array.isArray(chosen?.fields) ? chosen.fields : ['teamName', 'ownKit']);
      playerNameRow.hidden = !fset.has('playerName');
      playerKitRow.hidden = !fset.has('playerKit');
      oppNameRow.hidden = !fset.has('opponentName');
      oppKitRow.hidden = !fset.has('opponentKit');
    };
    syncFields();
    const thinkSel = select('推論レベル', [
      { value: 'medium', text: 'medium（推奨・標準分析）' },
      { value: 'high', text: 'high（深い戦術分析）' },
      { value: 'low', text: 'low（高速・低コスト）' }
    ], 'medium');
    const clipsSel = select('最大クリップ数', [
      { value: '18', text: '18 クリップ（推奨）' },
      { value: '12', text: '12 クリップ（標準）' },
      { value: '24', text: '24 クリップ（広範囲）' }
    ], '18');
    const annCount = row.events?.items?.filter(it => it.video === targetVideo.id).length ?? 0;
    const useAnnIn = h('input', { type: 'checkbox', checked: annCount > 0 });
    const form = h('div', 'sn-video-options',
      h('label', '', '分析スキル', skillSel),
      h('label', '', '自チーム名', teamNameIn),
      h('label', '', '自チームユニフォーム色（推奨）', ownKitIn),
      oppNameRow, oppKitRow,
      playerNameRow, playerKitRow,
      h('label', '', '推論レベル', thinkSel),
      h('label', '', '最大クリップ数（暗転・静止は自動除外）', clipsSel),
      h('label', 'check-row', useAnnIn,
        annCount > 0 ? 'dev 注釈の時刻（' + annCount + ' 件）を優先抽出する' : 'dev 注釈があれば時刻を優先抽出する（現在は 0 件のため均等サンプリング＋暗転除外）'));
    const ok = await ask({
      title: '動画から分析計画を作成',
      submit: '承認カードを作成',
      detail: [h('p', '', 'ここでの操作はまだ動画をダウンロード・Vertex AI 送信しません。次の承認カードで実行を確認します。'), form]
    });
    if (!ok || !fresh()) return;
    const library = { ...nav, selection: [...nav.selection], data: { ...data, ticket: null },
      detail: { ...detail }, retry: null };
    try {
      await ctx.startStudioVideo({
        skill: skillSel.value,
        team: team.key, game: row.game.key, video: targetVideo.playback,
        teamName: teamNameIn.value.trim() || undefined,
        ownKit: ownKitIn.value.trim() || undefined,
        opponentName: oppNameIn.value.trim() || undefined,
        opponentKit: oppKitIn.value.trim() || undefined,
        playerName: playerNameIn.value.trim() || undefined,
        playerKit: playerKitIn.value.trim() || undefined,
        thinkingLevel: thinkSel.value,
        maxClips: Number(clipsSel.value),
        useAnnotations: Boolean(useAnnIn.checked)
      }, library);
    } catch (error) {
      notify(error.display ?? '動画分析計画を作成できませんでした。', true);
    }
  }
  async function plan(row) {
    const yes = !Object.keys(s.plan).length || await ask({ title: '分析条件を入れ替えますか？',
      submit: '入れ替える', detail: '入力中の条件を消去して、選んだ試合の ID を設定します。' });
    if (!yes || !fresh()) return;
    const isEnemy = row.game.kind === 'enemy';
    const isPlayer = row.game.kind === 'individual';
    const skill = isEnemy ? 'opponent-scouting-gameplan' : isPlayer ? 'soccer-player' : 'own-team-match-review';
    const runner = !isPlayer && ctx.info().vertex?.available ? 'vertex' : undefined;
    return ctx.open('analysis', {
      plan: { skill, team: team.id, game: row.game.id, ...(runner ? { runner, model: 'gemini-4-neon', thinkingLevel: 'low' } : {}) },
      studioPlan: true
    });
  }
  function choose(index) {
    if (index !== detail.index) Object.assign(detail, { index, section: '注釈', video: '', phase: '' });
    const row = rows[index];
    if (rows.length > 1) group.replaceChildren(...rows.map((r, i) =>
      h('button', { 'aria-pressed': index === i, onclick: () => choose(i) }, h('b', '', '試合 ' + (i + 1)),
        h('span', 'truncate', r.game.name), h('span', 'push'), icon(index === i ? 'check' : 'right', 14))));
    const sections = { '注釈': annotations, '映像': videoList, '分析履歴': historyView };
    const area = h('div');
    const tabs = h('div', 'sn-sections');
    function show(section) {
      detail.section = section;
      tabs.replaceChildren(...Object.keys(sections).map(label => button(label, null, () => show(label), 'text-btn',
        { 'aria-pressed': label === section })));
      area.replaceChildren(sections[section](row, detail, (...args) => reviewVideo(ctx, team, row.game, ...args)));
    }
    show(detail.section || '注釈');
    const canQuickReview = Boolean(row.videos?.some(v => v.playback))
      && Boolean(ctx.info().vertex?.available) && !ctx.info().offline;
    const quickLabel = row.game.kind === 'enemy' ? '動画から敵チーム分析'
      : row.game.kind === 'individual' ? '動画から選手個人分析'
      : '動画から分析';
    body.replaceChildren(h('h3', 'sn-name', row.game.name),
      h('small', 'sn-identity', row.game.id + ' ・ 映像 ' + row.game.videos + ' 本'),
      ...(row.missing.length ? [h('p', 'callout', '一部の項目を取得できませんでした。上部の再読み込みから再試行できます。')] : []),
      phaseBars(row), tabs, area, h('div', 'actions',
        canQuickReview && button(quickLabel, 'play', () => startVideoReview(row), 'btn primary compact'),
        button('分析条件に反映', 'chart', () => plan(row), 'btn compact'),
        h('small', '', canQuickReview ? '自チーム・敵チーム・選手個人・練習レビューを選択し、確認後に実行します。' : 'チームと試合の ID を設定します。')));
  }
  choose(detail.index ?? 0);
  return h('div', '',
    h('button', { class: 'sn-back', onclick: back }, icon('back'), '試合一覧'),
    h('h2', 'sn-name', team.name),
    rows.length > 1 && [group, compare(rows, choose)],
    body, h('div', 'sn-selection',
      h('small', '', rows.length + '試合 ・ 送信なし'),
      h('span', 'push'), ticket ? button('スレッドで開く', 'thread', openThread, 'btn primary compact')
        : button('再取得', 'refresh', refresh, 'btn compact')));
}
