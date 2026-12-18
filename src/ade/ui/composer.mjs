import { $, h, button, tool, ask, modal, select, notify, showError } from './render.mjs';
import { icon } from './icons.mjs';

const commands = [
  ['/match', 'シュートを集計', 'pitch'], ['/doctor', '分析環境を確認', 'activity'],
  ['/git', 'Git の状態を確認', 'branch'], ['/files', 'ファイル一覧', 'folder'],
  ['/note ', 'ローカルメモ', 'note'], ['/help', '操作の一覧', 'info']
];
const modes = [
  ['ask', '相談', '会話と選んだ添付のみを送ります。'],
  ['read', '参照', 'プロジェクト内の許可されたファイルを Pi が選んで参照します。'],
  ['propose', '変更提案', 'ファイルを参照し、承認待ちの差分を提案できます。']
];

export function composer(ctx) {
  const prompt = $('prompt');
  const studioEnabled = ctx.info().studio.enabled;
  const available = studioEnabled ? [['/dev', 'dev のチームを検索', 'team'], ...commands] : commands;
  function teamSearch(text) {
    if (!studioEnabled || text.includes('\n')) return;
    const command = /^\/dev(?:\s+(.*))?$/i.exec(text);
    if (command) return command[1]?.trim() ?? '';
    if (/^(?:dev(?:環境)?の?)?チーム一覧(?:を?(?:見せて|教えて|表示)(?:ください)?)?[。？?]?$/i.test(text.replace(/\s+/g, ''))) return '';
  }
  const drafts = new Map();
  let current, sending = false, composing = false, pendingEdit = 0;
  function draft() {
    const t = ctx.thread();
    const fresh = ctx.info().studio.landing && !t.messages.length;
    if (!drafts.has(t.id)) drafts.set(t.id, { prompt: '', model: ctx.info().providerAvailable ? (fresh ? 'auto' : t.model) : 'local',
      mode: t.mode, attachments: [], skill: '', includeStudio: !!t.studio && ctx.info().studio.enabled });
    return drafts.get(t.id);
  }
  function autoresize() {
    prompt.style.height = 'auto';
    prompt.style.height = Math.min(200, prompt.scrollHeight) + 'px';
  }
  function controls() {
    const d = draft();
    const running = ctx.thread().running;
    const model = ctx.info().models.find(m => m.id === d.model);
    const local = d.model === 'local';
    const canAsk = ctx.info().providerAvailable;
    const attach = tool('ファイルを添付', 'clip', () => {
      if (!canAsk) return ctx.settings();
      ctx.open('files');
      notify('ファイルを開き「会話に添付」を選んでください。');
    });
    $('choices').replaceChildren(attach, button(model.name, local ? 'terminal' : 'spark', modelDialog, 'chip', {
      'aria-label': 'エージェントを選択　' + model.name }));
    $('choices').lastElementChild.append(icon('down', 12));
    if (local) $('choices').append(button('操作', 'layers', commandDialog, 'chip'));
    else $('choices').append(select('操作範囲', modes.map(([value, text]) => ({ value, text })), d.mode, value => { d.mode = value; controls(); }),
      tool('サッカー Skill を選択', 'ball', skillDialog));
    $('context').replaceChildren(...d.attachments.map(file => button(file.path, 'close', () => {
      d.attachments = d.attachments.filter(a => file !== a);
      controls();
    }, 'chip context-item')), ...(d.skill && !local ? [
      button(ctx.info().skills[d.skill], 'close', () => { d.skill = ''; controls(); }, 'chip context-item')
    ] : []));
    if (ctx.thread().studio && !local && ctx.info().studio.enabled) {
      $('context').prepend(button(d.includeStudio ? 'dev 集計を添付' : 'dev 集計を追加', d.includeStudio ? 'check' : 'plus', () => {
        d.includeStudio = !d.includeStudio;
        controls(); suggestions();
      }, 'chip context-item sn-attachment', { 'aria-pressed': d.includeStudio }));
    }
    $('submit').replaceChildren(running
      ? tool('実行を停止', 'stop', () => ctx.stop(running.id), 'send stop')
      : tool('送信', 'arrow', send, 'send', { disabled: sending || !prompt.value.trim() }));
    prompt.placeholder = local ? 'ローカル操作を入力、または / で選択' :
      studioEnabled && !d.includeStudio ? 'Pi に依頼、または /dev チーム名 で検索' : 'Pi に依頼する…';
    hint(local);
  }
  function hint(local) {
    const canAsk = ctx.info().providerAvailable;
    const search = teamSearch(prompt.value.trim()) !== undefined;
    $('hint').replaceChildren(search ? h('span', '', 'dev のチームを端末で検索 ・ Pi への送信なし') : local
      ? h('span', '', ctx.info().demo ? 'オフラインデモ ・ Pi への送信なし' : canAsk
        ? 'ローカル操作 ・ AI に質問するには Pi を選択' : 'Pi 未接続 ・ ローカル操作のみ')
      : h('span', '', 'OpenRouter に送信 ・ 利用料が発生します'),
    h('span', 'push'), h('span', 'keyboard-hint', 'Shift + Enter で改行'));
  }
  function suggestions() {
    const d = draft();
    const value = prompt.value;
    const list = $('suggest');
    if (value.startsWith('/') && !value.includes(' ') && !value.includes('\n')) {
      list.replaceChildren(...available.filter(([command]) => command.startsWith(value)).map(([command, desc, symbol]) =>
        button(command + '　' + desc, symbol, () => fill(command), 'choice')));
      list.classList.add('command-list');
    } else {
      list.classList.remove('command-list');
      const match = ctx.thread().match;
      const items = d.model === 'local' && !value && !ctx.thread().running ? [
        ...(match ? [button('前半', null, () => ctx.sendLocal('/match 1'), 'quick'),
          button('後半', null, () => ctx.sendLocal('/match 2'), 'quick')] : []),
        button('環境を診断', 'activity', () => ctx.sendLocal('/doctor'), 'quick'),
        button('メモ', 'note', () => fill('/note '), 'quick')
      ] : [];
      if (d.model !== 'local' && d.includeStudio && !value && !ctx.thread().running) {
        items.push(button('局面の傾向を聞く', 'chart', () => fill('各試合の注釈の内訳から、攻守の切り替えの傾向と映像で確かめたい点を教えてください。'), 'quick'),
          button('練習案を聞く', 'ball', () => fill('この試合集計から練習の仮説を2つ挙げ、次の試合でどう検証するか提案してください。'), 'quick'));
      }
      if (ctx.info().studio.enabled && !ctx.thread().messages.length && !value && !ctx.thread().running && !match) {
        items.unshift(button('dev の試合を選択', 'team', () => ctx.open('studio'), 'quick'));
      }
      list.replaceChildren(...items);
    }
  }
  function render() {
    const t = ctx.thread();
    const draftState = draft();
    if (current !== t.id || prompt.value !== draftState.prompt) {
      current = t.id;
      prompt.value = draftState.prompt;
    }
    $('compose').hidden = t.archived;
    controls();
    suggestions();
    autoresize();
  }
  function fill(text) {
    pendingEdit++;
    draft().prompt = text;
    ctx.chat();
    render();
    prompt.focus();
    prompt.setSelectionRange(text.length, text.length);
  }
  function quote(text, intent = 'この内容を確認し、根拠と改善案を整理してください。') {
    const d = draft();
    const limited = Array.from(text.trim());
    const clipped = limited.slice(0, 3200).join('') + (limited.length > 3200 ? '\n（以降省略）' : '');
    const ready = ctx.info().providerAvailable;
    if (ready && d.model === 'local') d.model = 'auto';
    const start = d.prompt.trim() || (ready ? intent : '/note ' + intent);
    fill(start + '\n\n' + clipped.replace(/^/gm, '> '));
    notify(ready ? '入力欄に引用しました。まだ送信していません。' : 'ローカルメモの下書きに引用しました');
  }
  function modelDialog() {
    const d = draft();
    const ready = ctx.info().providerAvailable;
    const box = h('div', 'dialog-body');
    const close = modal('エージェントを選択', box);
    for (const model of ctx.info().models) {
      const local = model.id === 'local';
      if (model.id === 'auto') {
        box.append(h('p', 'caption', 'PI　/　OPENROUTER'));
        if (!ready) box.append(h('div', 'callout', '現在は未接続です。', button('設定方法', 'settings', () => {
          close(); ctx.settings();
        }, 'text-btn')));
      }
      const desc = local ? '外部送信なし。集計、診断、メモなどの操作' : model.id === 'auto' ? '分析・実装向けの自動選択'
        : model.id === 'fast' ? '軽い相談向けの自動選択' : model.model;
      box.append(h('button', { class: 'choice', disabled: !local && !ready, onclick: () => {
        d.model = model.id;
        if (local) { d.attachments = []; d.skill = ''; }
        close();
        controls();
        suggestions();
        prompt.focus();
      } }, icon(local ? 'terminal' : 'spark'), h('div', '', h('b', '', model.name), h('small', '', desc)),
      h('span', 'push'), d.model === model.id && icon('check')));
    }
    if (ready) {
      box.append(h('p', 'caption', 'PI の操作範囲'));
      for (const [mode, title, desc] of modes) {
        box.append(h('button', { class: 'choice', onclick: () => {
          d.mode = mode;
          if (d.model === 'local') d.model = 'auto';
          close();
          controls();
          suggestions();
        } }, icon(mode === 'propose' ? 'diff' : mode === 'read' ? 'folder' : 'thread'),
        h('div', '', h('b', '', title), h('small', '', desc)), h('span', 'push'), d.mode === mode && icon('check')));
      }
    }
  }
  function commandDialog() {
    const close = modal('ローカル操作', h('div', 'dialog-body', available.map(([cmd, label, symbol]) =>
      button(label + '　' + cmd, symbol, () => { close(); fill(cmd); }, 'choice'))));
  }
  function skillDialog() {
    const d = draft();
    const close = modal('サッカー Skill を選択', h('div', 'dialog-body',
      h('p', 'muted', '選んだ Skill のガイドを Pi に渡します。試合データの分析は「分析」パネルで別途実行します。'),
      Object.entries(ctx.info().skills).map(([id, name]) => button(name, 'ball', () => {
        d.skill = id; close(); controls(); prompt.focus();
      }, 'choice'))));
  }
  function attach(file) {
    const d = draft();
    if (d.attachments.length >= 4) return notify('添付は4ファイルまでです。', true);
    if (!ctx.info().providerAvailable) return ctx.settings();
    if (!d.attachments.some(a => a.path === file.path)) d.attachments.push({ path: file.path, sha: file.sha });
    if (d.model === 'local') d.model = 'auto';
    ctx.chat();
    controls();
    suggestions();
    prompt.focus();
  }
  const consented = new Set();
  async function send() {
    if (composing || sending || !prompt.value.trim() || ctx.thread().running) return;
    const id = current;
    const d = draft();
    const text = prompt.value.trim();
    const team = teamSearch(text);
    if (team !== undefined) {
      d.prompt = '';
      render();
      return ctx.open('studio', { library: { selection: [], teamSearch: team } });
    }
    const passesToPi = d.model !== 'local' && !text.startsWith('/');
    const { includeStudio, ...rest } = d;
    const action = { ...rest, prompt: text };
    const studio = passesToPi && includeStudio && ctx.thread().studio;
    if (studio) action.studioConsent = studio.sha;
    const scope = id + '/' + d.mode;
    if (passesToPi && (studio || !consented.has(scope))) {
      const yes = await ask({ title: 'Pi へ送信しますか？', submit: '送信する', detail: [
        h('p', '', modes.find(([mode]) => mode === d.mode)[2]),
        studio && h('div', '', h('b', '', '今回送信する dev の集計'), h('pre', 'raw', studio.summary),
          h('p', '', '集計にはチーム名、試合名、ID、選手名、動画、メモは含まれません。')),
        h('p', '', 'この依頼と直近の Pi 会話、添付、参照したファイルの内容を OpenRouter に送ります。利用料が発生します。'),
        h('p', '', '秘密情報や共有できない試合データを含めないでください。ファイルへの反映には承認が必要です。')
      ] });
      if (!yes || current !== id) return;
      if (!studio) consented.add(scope);
    }
    sending = true;
    $('toasts').replaceChildren();
    controls();
    const edit = pendingEdit;
    try {
      await ctx.action('send', action);
      if (pendingEdit === edit || current !== id && d.prompt.trim() === text) {
        d.prompt = '';
        d.attachments = [];
      }
    } finally {
      sending = false;
      render();
      if (current === id) prompt.focus();
    }
  }
  prompt.oncompositionstart = () => { composing = true; };
  prompt.oncompositionend = () => { composing = false; };
  prompt.oninput = () => {
    pendingEdit++;
    draft().prompt = prompt.value;
    autoresize();
    suggestions();
    hint(draft().model === 'local');
    if (!ctx.thread().running) $('submit').firstElementChild.disabled = sending || !prompt.value.trim();
  };
  $('composer').onsubmit = e => { e.preventDefault(); send().catch(showError); };
  prompt.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !composing && e.keyCode !== 229) {
      e.preventDefault();
      send().catch(showError);
    }
    if (e.key === 'Escape') $('suggest').classList.remove('command-list');
  };
  return { render, fill, attach, quote, modelDialog, dirty: () => [...drafts.values()].some(d => d.prompt.trim()) };
}
