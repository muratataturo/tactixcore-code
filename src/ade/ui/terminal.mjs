import { h, button, tool, ask, copy, duration, notify, showError, skipShortcut } from './render.mjs';
import { icon } from './icons.mjs';
import { trimCommonIndent, parseTerminalFileLinks } from './text.mjs';

let watchTimer = null, watchMeta = null;

export function renderTerminalOutput(ctx, text, className = 'raw term-out') {
  const segments = parseTerminalFileLinks(text);
  if (segments.length === 1 && segments[0].type === 'text') {
    return h('pre', className, text);
  }
  const nodes = segments.map(seg => seg.type === 'text'
    ? seg.text
    : h('button', {
      type: 'button',
      class: 'term-link',
      title: seg.path + ' の ' + seg.line + ' 行目を開く',
      onclick: async () => {
        try {
          const loaded = await ctx.query('file', { path: seg.path });
          ctx.open('files', { file: loaded, preview: false, draft: undefined, line: seg.line });
        } catch (error) {
          showError(error);
        }
      }
    }, seg.text));
  return h('pre', className, nodes);
}

export function terminalPanel(ctx, s, draw) {
  const t = ctx.thread();
  const enabled = ctx.info().testsEnabled;
  const busy = !!t.running || t.archived;
  const presets = ctx.info().commandPresets ?? [];
  const runs = t.messages.filter(m => m.check?.kind === 'terminal' || m.check?.kind === 'tests').reverse();
  const procs = t.procs ?? [];

  async function startBg(cmd) {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    if (!enabled) return ctx.tests();
    const yes = await ask({
      title: 'バックグラウンドで起動しますか？',
      submit: '常駐起動する',
      detail: [
        h('code', '', ctx.state().rootPath || ctx.info().project),
        h('pre', 'raw', trimmed),
        h('p', 'muted', 'スレッドをブロックせずにバックグラウンドで動作します（同時2件まで）。端末タブからいつでも停止できます。')
      ]
    });
    if (yes && ctx.thread().id === t.id) {
      s.cmd = '';
      s.cmdHistoryIdx = -1;
      s.cmdDraft = '';
      await ctx.query('procStart', { command: trimmed, confirm: true });
      draw(true);
    }
  }

  async function execute(cmd) {
    const trimmed = cmd.trim();
    if (!trimmed || busy) return;
    if (!enabled) {
      return ctx.tests();
    }
    const yes = await ask({
      title: 'コマンドを実行しますか？',
      submit: '実行する',
      detail: [
        h('code', '', ctx.state().rootPath || ctx.info().project),
        h('pre', 'raw', trimmed),
        h('p', 'muted', 'この端末のユーザー権限で実行されます（上限 120 秒）。信頼できるコマンドのみ実行してください。')
      ]
    });
    if (yes && ctx.thread().id === t.id) {
      s.cmd = '';
      s.cmdHistoryIdx = -1;
      s.cmdDraft = '';
      await ctx.action('execCommand', { command: trimmed, confirm: true });
      draw(true);
    }
  }

  const cmdHistory = [];
  const seenCmd = new Set();
  for (let i = 0; i < runs.length; i++) {
    const cmd = runs[i].check?.command;
    if (cmd && !seenCmd.has(cmd)) { seenCmd.add(cmd); cmdHistory.push(cmd); }
  }
  if (!Number.isInteger(s.cmdHistoryIdx)) s.cmdHistoryIdx = -1;
  const input = h('input', {
    type: 'text',
    value: s.cmd ?? '',
    placeholder: enabled ? 'コマンドを入力（↑↓で履歴、例: node --test test/ade-host.test.mjs）' : '--allow-tests 起動で利用できます',
    disabled: !enabled || busy,
    spellcheck: 'false',
    'aria-label': '実行するコマンド',
    oninput: e => { s.cmd = e.target.value; s.cmdHistoryIdx = -1; },
    onkeydown: e => {
      if (skipShortcut(e) || !cmdHistory.length) return;
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (s.cmdHistoryIdx === -1) s.cmdDraft = input.value;
        if (s.cmdHistoryIdx + 1 < cmdHistory.length) {
          s.cmdHistoryIdx++;
          input.value = s.cmd = cmdHistory[s.cmdHistoryIdx];
        }
      } else if (e.key === 'ArrowDown' && s.cmdHistoryIdx >= 0) {
        e.preventDefault();
        s.cmdHistoryIdx--;
        input.value = s.cmd = s.cmdHistoryIdx === -1 ? (s.cmdDraft ?? '') : cmdHistory[s.cmdHistoryIdx];
      }
    }
  });

  const form = h('form', {
    class: 'term-form',
    onsubmit: e => {
      e.preventDefault();
      execute(input.value);
    }
  }, input,
  button('実行', 'play', () => execute(input.value), 'btn primary compact', { disabled: !enabled || busy }),
  button('常駐', 'activity', () => startBg(input.value), 'btn compact', { disabled: !enabled || t.archived, title: 'バックグラウンドプロセスとして起動' }));

  function toggleSchedule(minutes) {
    if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
      watchMeta = null;
      notify('定期チェックを停止しました');
      draw(true);
      return;
    }
    if (!enabled) return ctx.tests();
    if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
    const targetCmd = (s.cmd || '').trim() || 'node --test';
    watchMeta = { cmd: targetCmd, minutes, threadId: t.id };
    watchTimer = setInterval(() => {
      if (ctx.thread().id !== watchMeta?.threadId || ctx.thread().running || ctx.thread().archived) return;
      ctx.action('execCommand', { command: watchMeta.cmd, confirm: true }).catch(() => {});
    }, minutes * 60_000);
    notify(minutes + '分ごとの定期チェックを開始しました: ' + targetCmd);
    draw(true);
  }

  return h('div', 'pane-content',
    h('div', 'line-title', h('h2', '', '端末'), h('span', 'push'),
      watchMeta && h('span', 'badge good', watchMeta.minutes + '分監視中'),
      t.running && button('停止', 'stop', () => ctx.stop(t.running.id), 'btn compact')),
    h('div', 'crumb', icon(t.branch ? 'branch' : 'folder'),
      h('span', 'truncate maskable', ctx.state().rootPath || ctx.info().project),
      h('span', 'push'),
      ctx.state().rootPath && tool('作業パスをコピー', 'copy', () => copy(ctx.state().rootPath))),
    !enabled && h('div', 'callout',
      'コマンド実行を有効にするには、信頼できるプロジェクトで ', h('code', '', '--allow-tests'), ' を付けて起動してください。'),
    h('div', 'section-heading', 'クイック実行'),
    h('div', 'term-presets', [
      ...presets.map(p => button(p.label, 'terminal', () => execute(p.cmd), 'btn compact', {
        disabled: !enabled || busy, title: p.desc
      })),
      button(watchMeta ? '定期チェック停止' : '5分ごと自動チェック', 'clock', () => toggleSchedule(5), 'btn compact', {
        disabled: !enabled || t.archived
      })
    ]),
    form,
    procs.length > 0 && (() => {
      let runningCount = 0;
      for (let i = 0; i < procs.length; i++) if (procs[i].status === 'running') runningCount++;
      return [
      h('div', 'section-heading', 'バックグラウンドプロセス', h('span', 'count', runningCount)),
      ...procs.map(p => h('div', 'proc-card',
        h('div', 'meta',
          p.status === 'running' ? h('span', 'spinner') : icon(p.exitCode === 0 || p.status === 'stopped' ? 'check' : 'info', 14),
          h('code', 'truncate', p.command),
          h('span', 'push'),
          h('small', 'num', p.status === 'running' ? duration(Date.now() - p.startedAt) : p.status === 'stopped' ? '停止済み' : '終了 ' + p.exitCode),
          p.status === 'running' && button('停止', 'stop', async () => {
            await ctx.query('procStop', { procId: p.id });
            draw(true);
          }, 'text-btn')),
        p.output && renderTerminalOutput(ctx, p.output),
        p.output && h('div', 'actions',
          button('出力を引用', 'quote', () => ctx.quote(p.output, 'このバックグラウンドプロセスの出力を確認してください。'), 'text-btn', { disabled: t.archived }))))
      ];
    })(),
    t.running && h('div', 'term-live',
      h('div', 'meta', h('span', 'spinner'), h('b', '', t.running.label), h('span', 'push'), h('small', '', 'リアルタイム出力')),
      renderTerminalOutput(ctx, t.running.text || '実行中…')),
    h('div', 'section-heading', '実行履歴', h('span', 'count', runs.length)),
    runs.length
      ? runs.slice(0, 10).map(m => h('div', 'check-card',
        h('div', 'meta', icon(m.failed ? 'info' : 'check'), h('code', 'truncate', m.check.command || m.check.path),
          h('span', 'push'), '終了値 ', m.check.code ?? '—'),
        m.check.output && renderTerminalOutput(ctx, m.check.output),
        h('div', 'actions',
          m.check.output && button('出力を引用', 'quote', () => ctx.quote(m.check.output,
            'このコマンド出力を確認し、問題点と対応手順を教えてください。'), 'text-btn', { disabled: t.archived }),
          button('再実行', 'play', () => execute(m.check.command || 'node --test'), 'text-btn', { disabled: !enabled || busy }),
          m.check.output && tool('出力をコピー', 'copy', () => copy(trimCommonIndent(m.check.output))))))
      : h('p', 'muted', 'まだこのスレッドでコマンドは実行されていません。'));
}
