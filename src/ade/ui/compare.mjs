import { h, button, tool, empty, select, markdown, time } from './render.mjs';
import { icon } from './icons.mjs';

// Read only, with no model calls. The user chooses individual messages
// to copy into their draft in the active thread.
export async function comparePanel(ctx, state, draw) {
  const active = ctx.thread();
  const others = ctx.state().threads.filter(t => t.id !== active.id);
  if (!others.length) return empty('スレッドの比較', '別のスレッドを作成すると、ここに並べて表示できます。',
    button('サンプル試合を開く', 'pitch', ctx.sample));
  if (!others.some(t => t.id === state.other)) {
    state.other = others.find(t => t.id === active.source)?.id ?? others[0].id;
  }
  const { thread: other } = await ctx.query('state', { id: state.other });
  function entry(m) {
    const label = { user: 'あなた', note: 'メモ', assistant: m.model || 'TactixCore', system: '操作記録' }[m.role];
    return h('section', 'compared', h('div', 'meta', icon(m.role === 'user' ? 'thread' : m.role === 'note' ? 'note' : 'spark'),
      h('b', '', label), time(m.at), h('span', 'push'),
      tool('この発言を引用', 'clip', () => ctx.quote(other.title + '\n' + m.text), 'tool', { disabled: active.archived })),
    m.role === 'assistant' ? markdown(m.text) : h('div', 'verbatim', m.text),
    m.report && h('code', 'result-path', m.report.directory));
  }
  let pendingCount = 0;
  for (let i = 0; i < other.changes.length; i++) if (other.changes[i].status === 'pending') pendingCount++;
  const reversed = [];
  for (let i = other.messages.length - 1; i >= 0; i--) reversed.push(entry(other.messages[i]));
  return h('div', 'pane-content compare',
    h('div', 'line-title', h('h2', '', 'スレッドの比較'), h('span', 'push'), tool('比較を更新', 'refresh', () => draw(true)),
      button('入れ替え', 'split', () => ctx.swap(other.id), 'text-btn')),
    select('比較するスレッド', others.map(t => ({ value: t.id, text: (t.archived ? '保存済み　' : '') + t.title })),
      other.id, id => { state.other = id; draw(); }),
    h('div', 'crumb', icon(other.branch ? 'branch' : 'folder'), other.branch || ctx.info().project, h('span', 'push'),
      '確認待ち ', pendingCount, ' 件'),
    h('small', 'muted', '閲覧専用です。引用した発言は、作業中の会話の下書きに入ります。'),
    other.running && h('div', 'callout', other.running.label, ' を実行中', h('p', 'verbatim', other.running.text.slice(-1400))),
    reversed.length ? reversed : h('p', 'callout', 'まだ発言はありません。'));
}
