import { h, button, tool, time, copy, markdown, duration, ask, modal, notify } from './render.mjs';
import { icon } from './icons.mjs';
import { renderTerminalOutput } from './terminal.mjs';
import { formatBytesJa } from './text.mjs';

function activity(steps = [], elapsed) {
  if (!steps.length) return null;
  return h('details', 'activity', h('summary', '', icon('check', 14),
    steps.length === 1 ? steps[0].label : steps.length + ' 件の操作',
    steps.length === 1 && steps[0].detail && h('span', 'truncate', steps[0].detail),
    elapsed !== undefined && h('span', 'num', duration(elapsed)), icon('down', 13)),
  steps.map(s => h('div', 'step', icon('right', 12), s.label, ' ', s.detail)));
}

function planDetails(ctx, m) {
  const { fields: f, spec } = m.plan;
  const value = f.plan_sha256;
  const fields = [['チーム', spec.teamName || f.team_id], ['試合', f.game_ids.join('、')], ['対戦相手', spec.opponentName ?? f.opponent_id],
    ['自チーム色', spec.ownKit], ['相手色', spec.opponentKit],
    ['選手', spec.playerName ?? f.player_id], ['選手特徴', spec.playerKit],
    ['入力', spec.input ?? spec.videos?.join('\n')], ['監査素材', spec.bundle],
    ['クリップ数', spec.maxClips ? '最大 ' + spec.maxClips + ' 本（暗転自動除外）' : undefined],
    ['エンジン', f.coverage || 'ADK'], ['Code', f.code_version]];
  const ready = !ctx.info().offline && !m.started && !ctx.thread().running && !ctx.thread().archived;
  const retryReady = !ctx.info().offline && Boolean(m.failed) && !ctx.thread().running && !ctx.thread().archived;
  const isStudioVideo = Boolean(m.plan.studioTarget);
  async function run() {
    const confirmed = await ask({ title: 'この計画を実行しますか？', detail: [
      h('b', '', f.team_id + ' ／ ' + f.game_ids.join('、')),
      h('p', '', isStudioVideo
        ? 'dev から動画をローカルキャッシュ（studio-cache）へ取得し、Vertex AI へ送信してレポートを生成します（費用が発生します）。'
        : '信頼できる分析用の作業領域でのみ実行してください。Python が起動し、エンジンによっては外部への送信と費用が発生します。'),
      h('code', '', value)], submit: isStudioVideo ? '動画取得して実行' : '照合して実行' });
    if (confirmed) await ctx.action('execute', { message: m.id, sha: value });
  }
  async function rerender() {
    const confirmed = await ask({ title: '途中から再レンダリングしますか？', detail: [
      h('b', '', f.team_id + ' ／ ' + f.game_ids.join('、')),
      h('p', '', '保存した分析データと注釈から、HTML、映像、3D、照合用ファイルを別のフォルダに再生成します。Vertex AIへの再送はありません。'),
      h('code', '', value)], submit: '再レンダリング実行' });
    if (confirmed) await ctx.action('retryExecute', { message: m.id, sha: value, mode: 'rerender' });
  }
  async function rerun() {
    const confirmed = await ask({ title: 'この計画を再実行しますか？', detail: [
      h('b', '', f.team_id + ' ／ ' + f.game_ids.join('、')),
      h('p', '', isStudioVideo
        ? '動画キャッシュ（studio-cache）は再利用されます。Vertex AI への送信と推論費用が再度発生します。'
        : '信頼できる分析用の作業領域でのみ再実行してください。エンジンによっては外部への送信と費用が発生します。'),
      h('code', '', value)], submit: '再実行する' });
    if (confirmed) await ctx.action('retryExecute', { message: m.id, sha: value, mode: 'rerun' });
  }
  const dlNodes = [];
  for (let i = 0; i < fields.length; i++) {
    const [label, val] = fields[i];
    if (val) dlNodes.push(h('dt', '', label), h('dd', '', val));
  }
  return h('div', 'plan-card', h('dl', '', dlNodes),
  h('div', 'plan-hash', icon('shield'), 'SHA-256', h('code', '', value.slice(0, 14) + '…'), tool('計画のハッシュをコピー', 'copy', () => copy(value))),
  h('div', 'actions', button('計画を編集', 'edit', () => ctx.open('analysis', {
    plan: isStudioVideo ? { skill: spec.skill, team: spec.team, game: spec.game, runner: spec.runner, model: spec.model, thinkingLevel: spec.thinkingLevel }
      : { ...spec, video: spec.videos?.join('\n') }
  })),
  retryReady && m.failed.canRerender && button('途中から再レンダリング', 'refresh', rerender, 'btn primary'),
  retryReady && button('再実行', 'play', rerun, m.failed.canRerender ? 'btn' : 'btn primary'),
  !m.failed && button(m.started ? '実行受付済み' : ctx.info().offline ? 'オフライン' : '分析を実行', 'play', run, 'btn primary', { disabled: !ready })));
}

function changedFilesCard(ctx, ids = [], changesById = null) {
  if (!ids.length) return null;
  const items = [];
  for (let i = 0; i < ids.length; i++) {
    const ch = changesById ? changesById.get(ids[i]) : ctx.thread().changes.find(change => change.id === ids[i]);
    if (ch) items.push(ch);
  }
  if (!items.length) return null;
  const totalAdd = items.reduce((n, c) => n + (c.added ?? 0), 0);
  const totalDel = items.reduce((n, c) => n + (c.removed ?? 0), 0);
  const statusLabel = { pending: '確認待ち', applied: '反映済み', rejected: '却下', reverted: '取消' };
  const row = c => {
    const slash = c.path.lastIndexOf('/');
    const name = slash >= 0 ? c.path.slice(slash + 1) : c.path;
    const dir = slash >= 0 ? c.path.slice(0, slash) : '';
    return h('div', 'changed-row-wrap',
      h('button', { type: 'button', class: 'changed-row proposal', onclick: () => ctx.open('changes', { change: c.id }) },
        icon('file', 14),
        h('span', 'changed-name', name),
        dir && h('span', 'changed-dir', dir),
        h('span', 'changed-counts',
          (c.added > 0 || !c.removed) && h('span', 'changed-add', '+' + (c.added ?? 0)),
          c.removed > 0 && h('span', 'changed-del', '−' + c.removed)),
        h('span', 'changed-state', statusLabel[c.status] ?? ''),
        icon('right', 13)),
      c.status === 'applied' && tool('ファイルを開く', 'folder', async () => {
        const loaded = await ctx.query('file', { path: c.path });
        ctx.open('files', { file: loaded, preview: /\.mdx?$/i.test(c.path), draft: undefined });
      }, 'tool mini-md'));
  };
  return h('div', 'changed-card',
    items.length > 1 && h('div', 'changed-head', icon('diff', 14), items.length + ' ファイルの変更案',
      h('span', 'push'), h('span', 'changed-counts',
        h('span', 'changed-add', '+' + totalAdd), h('span', 'changed-del', '−' + totalDel))),
    items.map(row));
}

function citeSelection(ctx, m, container) {
  const sel = window.getSelection();
  const text = sel && container.contains(sel.anchorNode) ? sel.toString().trim() : '';
  if (!text) return notify('引用したい文章をドラッグして選択してください。', true);
  ctx.cite({ messageId: m.id, label: (m.model || '回答') + ' からの引用', text });
}

function messageView(ctx, m, changesById, idx) {
  const t = ctx.thread();
  const follow = h('div', 'micro-actions', tool('コピー', 'copy', () => copy(m.text)),
    tool('ここから分岐', 'fork', () => ctx.fork(m)));
  const stamps = h('time', { datetime: new Date(m.at).toISOString() }, time(m.at));
  if (m.role === 'user') {
    const [request, ...tail] = m.text.split('\n\n> ');
    const quote = tail.join('\n\n> ').replace(/^> /gm, '');
    return h('div', { class: 'user-turn', 'data-msg-id': m.id },
      h('div', 'bubble', m.studioSha && h('div', 'tagged', icon('team', 13), 'dev の試合集計を添付'),
        m.attachments?.map(f => h('div', 'tagged', icon('file', 13), f.path)), request,
        quote && h('details', 'quote', h('summary', '', '引用を表示　', quote.split('\n').length, '行'), h('pre', 'raw', quote))),
      h('div', 'meta', tool('入力欄に戻す', 'edit', () => ctx.fill(m.text)), follow, stamps));
  }
  if (m.role === 'note') {
    return h('div', { class: 'note', 'data-msg-id': m.id },
      h('div', 'meta', icon('note'), 'メモ', stamps, h('span', 'push'), follow),
      h('div', 'verbatim', m.text),
      m.annotation && h('div', 'note-annotation', h('img', {
        src: m.annotation, alt: '注釈画像',
        onclick: () => modal('注釈画像', h('div', 'dialog-body', h('img', { src: m.annotation, alt: '注釈画像', class: 'annotation-full' })))
      })));
  }
  if (m.role === 'system') {
    if (m.kind === 'compact') {
      const meta = m.compacted
        ? formatBytesJa(m.compacted.beforeBytes) + ' → ' + formatBytesJa(m.compacted.afterBytes)
          + '（' + (m.compacted.removedCount ?? 0).toLocaleString('ja-JP') + ' 件要約）'
        : '';
      return h('div', { class: 'compact-boundary', 'data-msg-id': m.id, role: 'separator', 'aria-live': 'polite', 'aria-label': '履歴圧縮境界' + (meta ? ' ' + meta : '') },
        h('span', 'compact-badge', icon('layers', 13), '履歴圧縮境界', meta && h('small', '', meta)),
        h('p', 'compact-note', m.text));
    }
    let lastUser = null;
    if (m.stopped) {
      const start = idx ?? t.messages.indexOf(m);
      for (let i = start - 1; i >= 0; i--) {
        if (t.messages[i].role === 'user') { lastUser = t.messages[i]; break; }
      }
    }
    return h('div', { 'data-msg-id': m.id },
      m.partialText && h('details', { class: 'partial-reply', open: '' },
        h('summary', '', icon('spark', 13), h('span', '', '中断前に受信した内容（未完了）'),
          h('span', 'push'), tool('コピー', 'copy', () => copy(m.partialText), 'tool mini-sm')),
        h('div', 'partial-reply-body', markdown(m.partialText))),
      h('div', 'journal' + (m.failed ? ' failure' : ''),
        icon(m.failed ? 'info' : 'check'),
        // Label cancelled and failed system records explicitly above/beside the text (t3code #63018).
        m.stopped && h('span', 'badge pending', '中断'),
        !m.stopped && m.failed && h('span', 'badge', 'エラー'),
        h('span', '', m.text),
        lastUser && button('入力欄に戻す', 'undo', () => ctx.fill(lastUser.text), 'text-btn'),
        stamps), changedFilesCard(ctx, m.proposals, changesById));
  }
  const showPitch = m.kind === 'shots' && m.matchHash === t.matchKey && t.match?.shots.some(shot => shot.id === m.focus);
  const refs = m.report;
  const article = h('article', { class: 'answer', 'data-msg-id': m.id }, h('div', 'author', h('img', { src: '/mark.svg', width: 24, height: 24, alt: '' }),
    h('b', '', 'TactixCore'), h('span', 'origin', m.model || 'ローカル'), stamps),
  m.kind === 'studio' && t.studio && h('div', 'sn-saved', h('b', '', t.studio.team),
    t.studio.games.map((name, i) => h('div', '', '試合 ' + (i + 1) + '　' + name)),
    h('small', '', new Date(t.studio.at).toLocaleString('ja-JP') + ' 取得 ・ 保存時点の集計')),
  activity(m.steps, m.elapsed), markdown(m.text),
  m.check && h('div', 'check-card', h('div', 'meta', icon(m.failed ? 'info' : 'check'), m.check.path || m.check.command,
    m.check.sha && h('code', '', m.check.sha.slice(0, 8)), h('span', 'push'), '終了値 ', m.check.code ?? '—'),
  m.check.output && h('details', { open: m.failed ? '' : null }, h('summary', '', '出力を確認'),
    renderTerminalOutput(ctx, m.check.output, 'raw')),
  h('div', 'actions', m.check.output && button('出力を引用', 'thread', () => ctx.quote(m.check.output,
    '検証結果を読み、修正箇所と再検証の手順を整理してください。'), 'text-btn'),
    m.check.kind === 'tests' && button('再実行', 'play', ctx.tests, 'text-btn', { disabled: t.archived || !!t.running }))),
  m.plan && planDetails(ctx, m),
  changedFilesCard(ctx, m.proposals, changesById),
  refs && h('div', 'result', h('div', 'meta', icon('shield'), '照合済み', h('code', '', refs.run_sha256.slice(0, 12)),
    tool('実行記録のハッシュをコピー', 'copy', () => copy(refs.run_sha256))),
    h('code', 'result-path', refs.directory),
    h('div', 'actions', button('レポート', 'file', () => ctx.open('analysis', { report: m.id, part: 'report' })),
      button('成果物・GCS', 'download', () => ctx.open('analysis', { report: m.id, part: 'artifacts' })),
      button('根拠', 'code', () => ctx.open('analysis', { report: m.id, part: 'evidence' })))),
  h('div', 'answer-actions', showPitch && [
    button(t.match.shots.find(shot => shot.id === m.focus).minute + '分の場面', 'pitch', () => ctx.open('pitch', {
      focus: m.focus, player: m.player || '', half: m.half || 0, zoom: false, curve: false }), 'btn compact'),
    button('レポートを作成', 'file', async () => {
      await ctx.action('reportDraft', { message: m.id });
      ctx.open('changes', { change: ctx.thread().changes.at(-1).id });
    }, 'btn compact', { disabled: t.archived || !!t.running })],
  (showPitch || refs || m.kind === 'studio') && button('開発に引き継ぐ', 'branch', () => ctx.fork(m, true), 'btn compact'),
  tool('選択箇所を引用', 'quote', () => citeSelection(ctx, m, article), 'tool', { onmousedown: e => e.preventDefault(), disabled: t.archived }),
  m.kind === 'diagnosis' && button('分析条件を設定', 'chart', () => ctx.open('analysis'), 'btn compact'),
  m.kind === 'git' && button('差分を開く', 'diff', () => ctx.open('changes'), 'btn compact'),
  m.kind === 'files' && button('ファイルを開く', 'folder', () => ctx.open('files'), 'btn compact'),
  follow, m.usage && h('span', 'tokens', m.usage.model && m.usage.model.replace('openai/', '') + ' ・ ',
    ((m.usage.input ?? 0) + (m.usage.output ?? 0)).toLocaleString('ja-JP') + ' tokens')));
  return article;
}

function welcome(ctx) {
  const ready = ctx.info().providerAvailable;
  const choice = (name, detail, symbol, action) => h('button', { class: 'starter', onclick: action },
    icon(symbol, 19), h('div', '', h('b', '', name), h('small', '', detail)), h('span', 'push'), icon('right', 14));
  return h('div', 'welcome',
    h('img', { src: '/mark.svg', width: 46, height: 46, alt: '' }),
    h('h1', '', '何から始めますか？'),
    h('p', '', ready ? '分析を進めたり、Pi とコードについて相談できます。' : 'このコンピュータ上で、試合の分析やコードの確認ができます。'),
    h('div', 'starters',
      ctx.info().studio.enabled && choice('チームから試合を開く', 'Strategy Navigator の dev で注釈や分析履歴を確認', 'team', () => ctx.open('studio')),
      choice('試合を分析する', '台帳・映像から実行計画を作成', 'chart', () => ctx.open('analysis')),
      choice('コードを確認する', 'ファイルを開いて変更を提案', 'code', () => ctx.open('files')),
      ctx.thread().match ? choice('シュートを集計する', 'ピッチ上で決定機を確認', 'pitch', () => ctx.sendLocal('/match'))
        : !ctx.info().studio.enabled && choice('サンプル試合を開く', '架空の試合でピッチと差分を試す', 'pitch', ctx.sample),
      ready ? choice('Pi と作業する', 'モデルと操作範囲を選択', 'spark', ctx.models)
        : choice('エージェントを設定する', 'Pi（OpenRouter / Vertex AI）の接続手順', 'settings', ctx.settings)));
}

export function activeRun(r) {
  return h('div', { class: 'answer active-run', 'data-run-id': r.id || '' },
    h('div', 'author', h('span', 'spinner'), h('b', '', r.label), '実行中', h('span', { id: 'timer' }, duration(Date.now() - r.at))),
    activity(r.steps), r.text && h('div', 'verbatim', r.text));
}

export function timeline(ctx) {
  const t = ctx.thread();
  const changesById = t.changes.length ? new Map(t.changes.map(c => [c.id, c])) : null;
  const nodes = t.messages.length ? t.messages.map((m, idx) => messageView(ctx, m, changesById, idx)) : [welcome(ctx)];
  if (t.running) nodes.push(activeRun(t.running));
  if (t.archived) nodes.push(button('このスレッドを復元する', 'restore', () => ctx.action('archive')));
  return nodes;
}
