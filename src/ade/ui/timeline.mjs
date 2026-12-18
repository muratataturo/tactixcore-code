import { h, button, tool, time, copy, markdown, duration, ask } from './render.mjs';
import { icon } from './icons.mjs';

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
  const fields = [['チーム', f.team_id], ['試合', f.game_ids.join('、')], ['対戦相手', f.opponent_id],
    ['選手', f.player_id], ['入力', spec.input ?? spec.videos?.join('\n')], ['監査素材', spec.bundle],
    ['エンジン', f.coverage || 'ADK'], ['Code', f.code_version]];
  const ready = !ctx.info().offline && !m.started && !ctx.thread().running && !ctx.thread().archived;
  async function run() {
    const confirmed = await ask({ title: 'この計画を実行しますか？', detail: [
      h('b', '', f.team_id + ' ／ ' + f.game_ids.join('、')), h('p', '', '信頼できる分析用の作業領域でのみ実行してください。Python が起動し、エンジンによっては外部への送信と費用が発生します。'),
      h('code', '', value)], submit: '照合して実行' });
    if (confirmed) await ctx.action('execute', { message: m.id, sha: value });
  }
  return h('div', 'plan-card', h('dl', '', fields.filter(pair => pair[1]).map(([label, val]) =>
    [h('dt', '', label), h('dd', '', val)])),
  h('div', 'plan-hash', icon('shield'), 'SHA-256', h('code', '', value.slice(0, 14) + '…'), tool('計画のハッシュをコピー', 'copy', () => copy(value))),
  h('div', 'actions', button('計画を編集', 'edit', () => ctx.open('analysis', { plan: { ...spec, video: spec.videos?.join('\n') } })),
    button(m.started ? '実行受付済み' : ctx.info().offline ? 'オフライン' : '分析を実行', 'play', run, 'btn primary', { disabled: !ready })));
}

function proposal(ctx, id) {
  const c = ctx.thread().changes.find(change => change.id === id);
  if (!c) return null;
  const label = { pending: '差分を確認', applied: '反映済み', rejected: '却下済み', reverted: '取消済み' }[c.status];
  return h('button', { class: 'proposal', onclick: () => ctx.open('changes', { change: id }) },
    icon('diff'), h('span', 'truncate', c.path), h('span', 'push'), h('b', '', label), icon('right', 14));
}

function messageView(ctx, m) {
  const t = ctx.thread();
  const follow = h('div', 'micro-actions', tool('コピー', 'copy', () => copy(m.text)),
    tool('ここから分岐', 'fork', () => ctx.fork(m)));
  const stamps = h('time', { datetime: new Date(m.at).toISOString() }, time(m.at));
  if (m.role === 'user') {
    const [request, ...tail] = m.text.split('\n\n> ');
    const quote = tail.join('\n\n> ').replace(/^> /gm, '');
    return h('div', 'user-turn',
      h('div', 'bubble', m.studioSha && h('div', 'tagged', icon('team', 13), 'dev の試合集計を添付'),
        m.attachments?.map(f => h('div', 'tagged', icon('file', 13), f.path)), request,
        quote && h('details', 'quote', h('summary', '', '引用を表示　', quote.split('\n').length, '行'), h('pre', 'raw', quote))),
      h('div', 'meta', tool('入力欄に戻す', 'edit', () => ctx.fill(m.text)), follow, stamps));
  }
  if (m.role === 'note') {
    return h('div', 'note', h('div', 'meta', icon('note'), 'メモ', stamps, h('span', 'push'), follow), h('div', 'verbatim', m.text));
  }
  if (m.role === 'system') return h('div', '', h('div', 'journal' + (m.failed ? ' failure' : ''),
    icon(m.failed ? 'info' : 'check'), h('span', '', m.text), stamps), m.proposals?.map(id => proposal(ctx, id)));
  const showPitch = m.kind === 'shots' && m.matchHash === t.matchKey && t.match?.shots.some(shot => shot.id === m.focus);
  const refs = m.report;
  return h('article', 'answer', h('div', 'author', h('img', { src: '/mark.svg', width: 24, height: 24, alt: '' }),
    h('b', '', 'TactixCore'), h('span', 'origin', m.model || 'ローカル'), stamps),
  m.kind === 'studio' && t.studio && h('div', 'sn-saved', h('b', '', t.studio.team),
    t.studio.games.map((name, i) => h('div', '', '試合 ' + (i + 1) + '　' + name)),
    h('small', '', new Date(t.studio.at).toLocaleString('ja-JP') + ' 取得 ・ 保存時点の集計')),
  activity(m.steps, m.elapsed), markdown(m.text),
  m.check && h('div', 'check-card', h('div', 'meta', icon(m.failed ? 'info' : 'check'), m.check.path || m.check.command,
    m.check.sha && h('code', '', m.check.sha.slice(0, 8)), h('span', 'push'), '終了値 ', m.check.code ?? '—'),
  m.check.output && h('details', { open: m.failed ? '' : null }, h('summary', '', '出力を確認'),
    h('pre', 'raw', m.check.output)),
  h('div', 'actions', m.check.output && button('出力を引用', 'thread', () => ctx.quote(m.check.output,
    '検証結果を読み、修正箇所と再検証の手順を整理してください。'), 'text-btn'),
    m.check.kind === 'tests' && button('再実行', 'play', ctx.tests, 'text-btn', { disabled: t.archived || !!t.running }))),
  m.plan && planDetails(ctx, m),
  m.proposals?.map(id => proposal(ctx, id)),
  refs && h('div', 'result', h('div', 'meta', icon('shield'), '照合済み', h('code', '', refs.run_sha256.slice(0, 12)),
    tool('実行記録のハッシュをコピー', 'copy', () => copy(refs.run_sha256))),
    h('code', 'result-path', refs.directory),
    h('div', 'actions', button('レポート', 'file', () => ctx.open('analysis', { report: m.id, part: 'report' })),
      button('根拠', 'code', () => ctx.open('analysis', { report: m.id, part: 'evidence' })))),
  h('div', 'answer-actions', showPitch && [
    button(t.match.shots.find(shot => shot.id === m.focus).minute + '分の場面', 'pitch', () => ctx.open('pitch', {
      focus: m.focus, player: m.player || '', half: m.half || 0, zoom: false, curve: false }), 'btn compact'),
    button('レポートを作成', 'file', async () => {
      await ctx.action('reportDraft', { message: m.id });
      ctx.open('changes', { change: ctx.thread().changes.at(-1).id });
    }, 'btn compact', { disabled: t.archived || !!t.running })],
  (showPitch || refs || m.kind === 'studio') && button('開発に引き継ぐ', 'branch', () => ctx.fork(m, true), 'btn compact'),
  m.kind === 'diagnosis' && button('分析条件を設定', 'chart', () => ctx.open('analysis'), 'btn compact'),
  m.kind === 'git' && button('差分を開く', 'diff', () => ctx.open('changes'), 'btn compact'),
  m.kind === 'files' && button('ファイルを開く', 'folder', () => ctx.open('files'), 'btn compact'),
  follow, m.usage && h('span', 'tokens', m.usage.model && m.usage.model.replace('openai/', '') + ' ・ ',
    ((m.usage.input ?? 0) + (m.usage.output ?? 0)).toLocaleString() + ' tokens')));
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
        : choice('エージェントを設定する', 'Pi と OpenRouter の接続手順', 'settings', ctx.settings)));
}

export function activeRun(r) {
  return h('div', 'answer active-run',
    h('div', 'author', h('span', 'spinner'), h('b', '', r.label), '実行中', h('span', { id: 'timer' }, duration(Date.now() - r.at))),
    activity(r.steps), r.text && h('div', 'verbatim', r.text));
}

export function timeline(ctx) {
  const t = ctx.thread();
  const nodes = t.messages.length ? t.messages.map(m => messageView(ctx, m)) : [welcome(ctx)];
  if (t.running) nodes.push(activeRun(t.running));
  if (t.archived) nodes.push(button('このスレッドを復元する', 'restore', () => ctx.action('archive')));
  return nodes;
}
