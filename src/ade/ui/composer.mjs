import { $, h, button, tool, ask, modal, select, notify, showError, storageGet, storageSet } from './render.mjs';
import { icon } from './icons.mjs';
import { countSecrets, redactSecrets } from './text.mjs';

const commands = [
  ['/match', 'シュートを集計', 'pitch'], ['/doctor', '分析環境を確認', 'activity'],
  ['/git', 'Git の状態を確認', 'branch'], ['/files', 'ファイル一覧', 'folder'],
  ['/note ', 'ローカルメモ', 'note'], ['/todo ', 'チェックリストに追加', 'check'],
  ['/thinking ', '推論レベルを切替', 'activity'],
  ['/compact', '履歴を要約して圧縮', 'layers'],
  ['/help', '操作の一覧', 'info']
];
const modes = [
  ['ask', '相談', '会話と選んだ添付のみを送ります。'],
  ['read', '参照', 'プロジェクト内の許可されたファイルを Pi が選んで参照します。'],
  ['propose', '変更提案', 'ファイルを参照し、承認待ちの差分を提案できます。']
];

function formatCitationsBlock(citations) {
  if (!citations?.length) return '';
  let out = '';
  for (let i = 0; i < citations.length; i++) {
    out += '\n\n' + citations[i].text.replace(/^/gm, '> ');
  }
  return out;
}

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
  let current, sending = false, composing = false, pendingEdit = 0, mentionTimer = null, mentionSeq = 0, activeMention = -1;
  const SpeechRec = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  let recognition = null, dictating = false, dictationThreadId = null;
  let pendingAfterDictation = null;
  function stopDictation() {
    if (!recognition) { dictating = false; dictationThreadId = null; return; }
    try { recognition.stop(); } catch { /* already stopped */ }
  }
  function flushAfterDictation() {
    const fn = pendingAfterDictation;
    pendingAfterDictation = null;
    if (fn) Promise.resolve(fn()).catch(showError);
  }
  function toggleDictation() {
    if (!SpeechRec) return notify('このブラウザは音声入力に対応していません。', true);
    if (dictating) {
      stopDictation();
      return;
    }
    try {
      const targetId = current;
      const rec = new SpeechRec();
      rec.lang = 'ja-JP';
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = e => {
        let added = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) added += e.results[i][0].transcript;
        }
        // Only write dictated words into the thread that started recording (orca #73889).
        if (added && targetId && drafts.has(targetId)) {
          const targetDraft = drafts.get(targetId);
          targetDraft.prompt = targetDraft.prompt + (targetDraft.prompt && !/\s$/.test(targetDraft.prompt) ? ' ' : '') + added.trim();
          if (current === targetId) {
            prompt.value = targetDraft.prompt;
            autoresize();
            controls();
          }
        }
      };
      rec.onerror = e => {
        dictating = false;
        dictationThreadId = null;
        recognition = null;
        controls();
        const code = e?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          notify('マイクの利用が許可されていません。ブラウザと OS のマイク権限を確認してください。', true);
        } else if (code === 'audio-capture') {
          notify('マイクを検出できません。ミュート設定や接続を確認してください。', true);
        } else if (code === 'network') {
          notify('音声認識の通信に失敗しました。接続を確認してください。', true);
        } else if (code === 'no-speech') {
          notify('音声を検出できませんでした。ミュートになっていないか確認してください。', true);
        }
        flushAfterDictation();
      };
      rec.onend = () => {
        dictating = false;
        dictationThreadId = null;
        recognition = null;
        controls();
        flushAfterDictation();
      };
      recognition = rec;
      dictating = true;
      dictationThreadId = targetId;
      rec.start();
      controls();
    } catch {
      dictating = false;
      dictationThreadId = null;
      recognition = null;
      notify('音声入力を開始できませんでした。マイク権限を確認してください。', true);
    }
  }
  const isModelReady = model => {
    const info = ctx.info();
    if (!model || model.id === 'local') return true;
    if (model.provider === 'vertex') return Boolean(info.vertex?.available);
    return info.openRouterAvailable !== undefined ? Boolean(info.openRouterAvailable) : Boolean(info.providerAvailable);
  };
  const firstReadyModel = () => {
    const info = ctx.info();
    if (info.openRouterAvailable ?? info.providerAvailable) return 'auto';
    if (info.vertex?.available) return 'vertex-gemini-4-carbon';
    return 'local';
  };
  function draft() {
    const t = ctx.thread();
    const fresh = ctx.info().studio.landing && !t.messages.length;
    const savedThinking = storageGet('localStorage', 'ade.thinkingLevel');
    const defaultThinking = t.thinkingLevel ?? (savedThinking || 'auto');
    if (!drafts.has(t.id)) {
      const candidate = fresh ? firstReadyModel() : (t.model || firstReadyModel());
      const modelObj = ctx.info().models.find(m => m.id === candidate);
      const initialModel = isModelReady(modelObj) ? candidate : firstReadyModel();
      drafts.set(t.id, { prompt: '', model: initialModel,
        mode: t.mode, thinkingLevel: defaultThinking, attachments: [], citations: [], skill: '', includeStudio: !!t.studio && ctx.info().studio.enabled });
    }
    return drafts.get(t.id);
  }
  function autoresize() {
    prompt.style.height = 'auto';
    prompt.style.height = Math.min(200, prompt.scrollHeight) + 'px';
  }
  function controls() {
    const d = draft();
    const running = ctx.thread().running;
    const models = ctx.info().models;
    const model = models.find(m => m.id === d.model) ?? models[0] ?? { id: 'local', name: 'ローカル' };
    if (d.model !== model.id) d.model = model.id;
    const local = d.model === 'local';
    const canAsk = ctx.info().providerAvailable;
    const attach = tool('ファイルを添付', 'clip', () => {
      if (!canAsk) return ctx.settings();
      ctx.open('files');
      notify('ファイルを開き「会話に添付」を選んでください。');
    });
    const micBtn = SpeechRec && tool(dictating ? '音声入力を停止' : '音声入力（ディクテーション）', 'mic', toggleDictation,
      'tool' + (dictating ? ' active' : ''));
    $('choices').replaceChildren(attach, micBtn, button(model.name, local ? 'terminal' : 'spark', modelDialog, 'chip', {
      'aria-label': 'エージェントを選択　' + model.name }));
    $('choices').lastElementChild.append(icon('down', 12));
    if (local) $('choices').append(button('操作', 'layers', commandDialog, 'chip'));
    else {
      const levels = ctx.info().thinkingLevels ?? [];
      const curLevel = levels.find(l => l.id === d.thinkingLevel) ?? levels[0];
      $('choices').append(select('操作範囲', modes.map(([value, text]) => ({ value, text })), d.mode, value => { d.mode = value; controls(); }),
        curLevel && button('推論: ' + curLevel.name, 'activity', thinkingDialog, 'chip', {
          'aria-label': '推論レベルを選択　' + curLevel.name,
          title: 'Pi の推論レベル（⌘K から変更可）'
        }),
        tool('サッカー Skill を選択', 'ball', skillDialog));
    }
    $('context').replaceChildren(...d.attachments.map(file => button(file.path, 'close', () => {
      d.attachments = d.attachments.filter(a => file !== a);
      controls();
    }, 'chip context-item')), ...d.citations.map((c, idx) => h('span', 'chip context-item cite-chip',
      h('button', { type: 'button', class: 'cite-jump truncate', title: '元の箇所へ移動: ' + c.text.slice(0, 80),
        onclick: () => ctx.jumpToMessage?.(c.messageId) }, icon('quote', 12), ' ', c.text.replace(/\s+/g, ' ').slice(0, 28)),
      tool('引用を削除', 'close', () => { d.citations.splice(idx, 1); controls(); }, 'tool mini-xs'))),
    ...(d.skill && !local ? [
      button(ctx.info().skills[d.skill], 'close', () => { d.skill = ''; controls(); }, 'chip context-item')
    ] : []));
    if (ctx.thread().studio && !local && ctx.info().studio.enabled) {
      $('context').prepend(button(d.includeStudio ? 'dev 集計を添付' : 'dev 集計を追加', d.includeStudio ? 'check' : 'plus', () => {
        d.includeStudio = !d.includeStudio;
        controls(); suggestions();
      }, 'chip context-item sn-attachment', { 'aria-pressed': d.includeStudio }));
    }
    const secretHits = countSecrets(prompt.value);
    if (secretHits > 0) {
      $('context').prepend(button('秘密情報 ' + secretHits + ' 件を伏せ字にする', 'shield', () => {
        const cleaned = redactSecrets(prompt.value);
        draft().prompt = cleaned;
        prompt.value = cleaned;
        autoresize();
        controls();
      }, 'chip context-item secret-warn'));
    }
    const hasText = !!prompt.value.trim();
    if (running) {
      $('submit').replaceChildren(
        hasText && button('途中修正', 'spark', () => steerCurrent(), 'btn compact', { disabled: sending, title: 'ツール実行を止めずに追加指示を送る' }),
        hasText && button('キュー', 'queue', () => enqueueCurrent(), 'btn compact', { disabled: sending, title: '完了後に自動実行するキューに積む' }),
        tool('実行を停止', 'stop', () => ctx.stop(running.id), 'send stop')
      );
    } else {
      $('submit').replaceChildren(tool('送信', 'arrow', send, 'send', { disabled: sending || !hasText }));
    }
    renderQueue();
    prompt.placeholder = running ? '実行中でも途中修正またはキューに追加できます…'
      : local ? 'ローカル操作を入力、または / で選択'
      : studioEnabled && !d.includeStudio ? 'Pi に依頼、または /dev チーム名 で検索' : 'Pi に依頼する…';
    hint(local);
  }
  let draggedQueueId = null;
  let lastQueueSig = '';
  function renderQueue() {
    const bar = $('queue-bar');
    if (!bar) return;
    const queue = ctx.thread().queue ?? [];
    if (!queue.length) {
      lastQueueSig = '';
      if (bar.childNodes.length) bar.replaceChildren();
      return;
    }
    const sig = queue.map(item => item.id + ':' + (item.steer ? '1' : '0') + ':' + item.prompt).join('\u0000');
    // Skip rebuilding queue DOM on unchanged streaming/poll frames (hermes-agent #174195).
    if (sig === lastQueueSig && bar.childNodes.length) return;
    lastQueueSig = sig;
    bar.replaceChildren(...queue.map((item, idx) => {
      const el = h('div', {
        class: 'queue-item' + (item.steer ? ' steer' : ''),
        draggable: 'true',
        ondragstart: e => { draggedQueueId = item.id; el.classList.add('dragging'); e.dataTransfer?.setData('text/plain', item.id); },
        ondragend: () => { draggedQueueId = null; el.classList.remove('dragging'); },
        ondragover: e => { e.preventDefault(); },
        ondrop: async e => {
          e.preventDefault();
          if (!draggedQueueId || draggedQueueId === item.id) return;
          await ctx.query('queueReorder', { itemId: draggedQueueId, toIndex: idx });
        }
      },
      h('span', 'queue-badge', '待機 ' + (idx + 1)),
      h('span', 'queue-text', item.prompt),
      idx > 0 && tool('上へ移動', 'up', () => ctx.query('queueReorder', { itemId: item.id, toIndex: idx - 1 }), 'tool mini-md'),
      idx < queue.length - 1 && tool('下へ移動', 'down', () => ctx.query('queueReorder', { itemId: item.id, toIndex: idx + 1 }), 'tool mini-md'),
      tool('入力欄に戻して編集', 'edit', async () => {
        await ctx.query('queueRemove', { itemId: item.id });
        // Keep slash commands and exact message text when editing a queued item (t3code #56026).
        fill(item.prompt);
      }, 'tool mini-md'),
      tool('キューから削除', 'close', () => ctx.query('queueRemove', { itemId: item.id }), 'tool mini-md'));
      return el;
    }));
  }
  async function steerCurrent() {
    const text = prompt.value.trim();
    if (!text || sending) return;
    sending = true;
    try {
      await ctx.query('steer', { prompt: text });
      draft().prompt = '';
      notify('進行中のターンへ途中修正を送りました');
    } finally {
      sending = false;
      render();
    }
  }
  async function enqueueCurrent() {
    const d = draft();
    const text = prompt.value.trim();
    if (!text || sending) return;
    sending = true;
    try {
      const { includeStudio, citations = [], ...rest } = d;
      const citedBlock = formatCitationsBlock(citations);
      await ctx.query('queueAdd', { ...rest, prompt: text + citedBlock, studioConsent: includeStudio && ctx.thread().studio ? ctx.thread().studio.sha : undefined });
      d.prompt = '';
      d.attachments = [];
      d.citations = [];
      notify('実行キューに追加しました（ドラッグで並び替え可能）');
    } finally {
      sending = false;
      render();
    }
  }
  const useModEnter = () => storageGet('localStorage', 'ade.sendKey') === 'mod-enter';
  function hint(local) {
    const info = ctx.info();
    const canAsk = info.providerAvailable;
    const selectedModel = info.models.find(m => m.id === draft().model);
    const isVertex = selectedModel?.provider === 'vertex';
    const search = teamSearch(prompt.value.trim()) !== undefined;
    const modHint = useModEnter() ? (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ + Enter で送信' : 'Ctrl + Enter で送信') : 'Shift + Enter で改行';
    const destHint = isVertex
      ? 'Vertex AI (' + (info.vertex?.project || 'Google Cloud') + ' / ' + (info.vertex?.location || 'global') + ') に送信 ・ 利用料が発生します'
      : 'OpenRouter に送信 ・ 利用料が発生します';
    $('hint').replaceChildren(search ? h('span', '', 'dev のチームを端末で検索 ・ Pi への送信なし') : local
      ? h('span', '', info.demo ? 'オフラインデモ ・ Pi への送信なし' : canAsk
        ? 'ローカル操作 ・ AI に質問するには Pi / Vertex AI を選択' : 'Pi 未接続 ・ ローカル操作のみ')
      : h('span', '', destHint),
    h('span', 'push'), h('span', 'keyboard-hint', modHint));
  }
  function clearMentionPopup() {
    clearTimeout(mentionTimer);
    mentionSeq++;
    activeMention = -1;
    const list = $('suggest');
    if (list) list.classList.remove('mention-list');
  }
  function setActiveMention(idx) {
    const items = [...$('suggest').querySelectorAll('button.mention-item')];
    if (!items.length) { activeMention = -1; return; }
    activeMention = ((idx % items.length) + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle('active', i === activeMention));
    items[activeMention].scrollIntoView({ block: 'nearest' });
  }
  function suggestions() {
    const d = draft();
    const value = prompt.value;
    const list = $('suggest');
    const atMatch = /(?:^|\s)@([^\s@]{0,60})$/.exec(value.slice(0, prompt.selectionStart ?? value.length));
    if (atMatch && !ctx.thread().archived) {
      const q = atMatch[1];
      const originId = current;
      const reqId = ++mentionSeq;
      clearTimeout(mentionTimer);
      mentionTimer = setTimeout(async () => {
        try {
          const { items } = await ctx.query('mention', { query: q });
          if (reqId !== mentionSeq || current !== originId || document.activeElement !== prompt) return;
          if (!items.length) { list.replaceChildren(); list.classList.remove('mention-list'); activeMention = -1; return; }
          list.classList.remove('command-list');
          list.classList.add('mention-list');
          list.replaceChildren(...items.slice(0, 10).map((item, idx) => h('button', {
            type: 'button',
            class: 'mention-item' + (idx === 0 ? ' active' : ''),
            onclick: async () => {
              const before = prompt.value.slice(0, prompt.selectionStart ?? prompt.value.length);
              const after = prompt.value.slice(prompt.selectionStart ?? prompt.value.length);
              const replaced = before.replace(/@[^\s@]{0,60}$/, item.repo ? '@' + item.label + ' ' : '');
              draft().prompt = replaced + after;
              prompt.value = draft().prompt;
              prompt.setSelectionRange?.(replaced.length, replaced.length);
              clearMentionPopup();
              list.replaceChildren();
              if (!item.repo && ctx.info().providerAvailable) {
                try {
                  const file = await ctx.query('file', { path: item.path });
                  attach(file);
                } catch { /* fallback to path mention */ }
              } else {
                controls();
                prompt.focus();
                prompt.setSelectionRange?.(replaced.length, replaced.length);
              }
            }
          }, icon('file', 13), item.repo && h('span', 'mention-repo', item.repo), h('span', 'truncate', item.path))));
          activeMention = 0;
        } catch { /* ignore transient */ }
      }, 90);
      return;
    }
    clearMentionPopup();
    if (value.startsWith('/') && !value.includes(' ') && !value.includes('\n')) {
      const items = [];
      for (let i = 0; i < available.length; i++) {
        const [command, desc, symbol] = available[i];
        if (command.startsWith(value)) items.push(button(command + '　' + desc, symbol, () => fill(command), 'choice'));
      }
      list.replaceChildren(...items);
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
      // Stop any active dictation when switching threads so words cannot land in the wrong composer (orca #73889).
      if (current && current !== t.id && dictating && dictationThreadId === current) {
        pendingAfterDictation = null;
        stopDictation();
      }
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
    clearMentionPopup();
    draft().prompt = text;
    ctx.chat();
    render();
    prompt.focus();
    prompt.setSelectionRange(text.length, text.length);
  }
  function cite({ messageId, label = '引用', text }) {
    const d = draft();
    if (d.citations.length >= 4) return notify('引用チップは4件まで追加できます。', true);
    const cleaned = text.trim().slice(0, 1600);
    if (!cleaned) return;
    d.citations.push({ messageId, label, text: cleaned });
    ctx.chat();
    controls();
    prompt.focus();
    notify('引用チップを追加しました（クリックで元の箇所へ移動）');
  }
  function quote(text, intent = 'この内容を確認し、根拠と改善案を整理してください。') {
    const d = draft();
    const limited = Array.from(text.trim());
    const clipped = limited.slice(0, 3200).join('') + (limited.length > 3200 ? '\n（以降省略）' : '');
    const ready = ctx.info().providerAvailable;
    if (ready && d.model === 'local') d.model = firstReadyModel();
    const start = d.prompt.trim() || (ready ? intent : '/note ' + intent);
    fill(start + '\n\n' + clipped.replace(/^/gm, '> '));
    notify(ready ? '入力欄に引用しました。まだ送信していません。' : 'ローカルメモの下書きに引用しました');
  }
  function modelDialog() {
    const d = draft();
    const info = ctx.info();
    const orReady = info.openRouterAvailable !== undefined ? Boolean(info.openRouterAvailable) : Boolean(info.providerAvailable);
    const vertex = info.vertex ?? { available: false, location: 'global' };
    const box = h('div', 'dialog-body');
    const close = modal('エージェントを選択', box);
    let shownVertexHeader = false;
    for (const model of info.models) {
      const local = model.id === 'local';
      const isVertex = model.provider === 'vertex';
      const enabled = local || (isVertex ? Boolean(vertex.available) : orReady);
      if (model.id === 'auto') {
        box.append(h('p', 'caption', 'PI　/　OPENROUTER'));
        if (!orReady) box.append(h('div', 'callout', 'OpenRouter は未接続です。', button('設定方法', 'settings', () => {
          close(); ctx.settings();
        }, 'text-btn')));
      }
      if (isVertex && !shownVertexHeader) {
        shownVertexHeader = true;
        box.append(h('p', 'caption', 'PI　/　VERTEX AI（GOOGLE CLOUD）'));
        if (vertex.available) {
          const authLabel = vertex.method === 'api_key' ? 'API キー' : vertex.method === 'service_account' ? 'サービスアカウント' : 'ADC';
          box.append(h('small', 'muted', '認証済み: ' + (vertex.project ? vertex.project + ' / ' : '') + vertex.location + '（' + authLabel + '）'));
        } else {
          box.append(h('div', 'callout', vertex.reason || 'Vertex AI は未認証です。',
            button('再確認', 'refresh', async () => {
              await ctx.refreshVertex?.();
              close();
              modelDialog();
            }, 'text-btn'),
            button('設定方法', 'settings', () => { close(); ctx.settings(); }, 'text-btn')));
        }
      }
      const desc = local ? '外部送信なし。集計、診断、メモなどの操作' : model.id === 'auto' ? '分析・実装向けの自動選択'
        : model.id === 'fast' ? '軽い相談向けの自動選択' : model.model;
      box.append(h('button', { class: 'choice', disabled: !enabled, onclick: () => {
        d.model = model.id;
        if (local) { d.attachments = []; d.skill = ''; }
        close();
        controls();
        suggestions();
        prompt.focus();
      } }, icon(local ? 'terminal' : 'spark'), h('div', '', h('b', '', model.name), h('small', '', desc)),
      h('span', 'push'), d.model === model.id && icon('check')));
    }
    if (info.providerAvailable) {
      box.append(h('p', 'caption', 'PI の操作範囲'));
      for (const [mode, title, desc] of modes) {
        box.append(h('button', { class: 'choice', onclick: () => {
          d.mode = mode;
          if (d.model === 'local') d.model = firstReadyModel();
          close();
          controls();
          suggestions();
        } }, icon(mode === 'propose' ? 'diff' : mode === 'read' ? 'folder' : 'thread'),
        h('div', '', h('b', '', title), h('small', '', desc)), h('span', 'push'), d.mode === mode && icon('check')));
      }
    }
  }
  function thinkingDialog() {
    const d = draft();
    const levels = ctx.info().thinkingLevels ?? [];
    const close = modal('推論レベルを選択', h('div', 'dialog-body',
      h('p', 'muted', 'Pi の createAgentSession({ thinkingLevel }) に渡す推論レベルを選びます（既定値として保存されます）。'),
      levels.map(level => h('button', {
        class: 'choice',
        onclick: () => {
          d.thinkingLevel = level.id;
          storageSet('localStorage', 'ade.thinkingLevel', level.id);
          if (d.model === 'local' && ctx.info().providerAvailable) d.model = firstReadyModel();
          close();
          controls();
          prompt.focus();
        }
      }, icon('activity'), h('div', '', h('b', '', level.name), h('small', '', level.desc)),
      h('span', 'push'), (d.thinkingLevel ?? 'auto') === level.id && icon('check')))));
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
    if (d.model === 'local') d.model = firstReadyModel();
    ctx.chat();
    controls();
    suggestions();
    prompt.focus();
  }
  const consented = new Set();
  async function send() {
    if (composing || sending || ctx.thread().running) return;
    // Wait for pending dictated words before sending (orca #73889).
    if (dictating && dictationThreadId === current) {
      const originId = current;
      pendingAfterDictation = () => {
        if (current === originId && prompt.value.trim()) return send();
      };
      stopDictation();
      return;
    }
    if (!prompt.value.trim()) return;
    if (ctx.online && !ctx.online()) {
      return notify('ローカルサーバーに再接続中です。接続が戻り次第送信できます（入力内容は保持しています）。', true);
    }
    const id = current;
    const d = draft();
    const text = prompt.value.trim();
    const team = teamSearch(text);
    if (team !== undefined) {
      d.prompt = '';
      render();
      return ctx.open('studio', { library: { selection: [], teamSearch: team } });
    }
    const thinkingCmd = /^\/thinking(?:\s+(.*))?$/i.exec(text);
    if (thinkingCmd && !text.includes('\n')) {
      const levels = ctx.info().thinkingLevels ?? [];
      const arg = (thinkingCmd[1] ?? '').trim().toLowerCase();
      d.prompt = '';
      if (!arg) {
        render();
        return thinkingDialog();
      }
      const match = levels.find(l => l.id === arg);
      if (!match) {
        let valid = '';
        for (let i = 0; i < levels.length; i++) valid += (i ? ' / ' : '') + levels[i].id;
        render();
        return notify('指定できる推論レベル: ' + valid, true);
      }
      d.thinkingLevel = match.id;
      storageSet('localStorage', 'ade.thinkingLevel', match.id);
      if (d.model === 'local' && ctx.info().providerAvailable) d.model = firstReadyModel();
      render();
      return notify('推論レベルを ' + match.name + ' に変更しました');
    }
    const passesToPi = d.model !== 'local' && !text.startsWith('/');
    const { includeStudio, citations = [], ...rest } = d;
    const citedBlock = formatCitationsBlock(citations);
    const action = { ...rest, prompt: text + citedBlock };
    const studio = passesToPi && includeStudio && ctx.thread().studio;
    if (studio) action.studioConsent = studio.sha;
    const selectedModel = ctx.info().models.find(m => m.id === d.model);
    const isVertex = selectedModel?.provider === 'vertex';
    const destLabel = isVertex ? 'Vertex AI（Google Cloud）' : 'OpenRouter';
    const scope = id + '/' + d.mode + '/' + (isVertex ? 'vertex' : 'openrouter');
    if (passesToPi && (studio || !consented.has(scope))) {
      const yes = await ask({ title: (isVertex ? 'Vertex AI' : 'Pi') + ' へ送信しますか？', submit: '送信する', detail: [
        h('p', '', modes.find(([mode]) => mode === d.mode)[2]),
        studio && h('div', '', h('b', '', '今回送信する dev の集計'), h('pre', 'raw', studio.summary),
          h('p', '', '集計にはチーム名、試合名、ID、選手名、動画、メモは含まれません。')),
        h('p', '', 'この依頼と直近の Pi 会話、添付、参照したファイルの内容を ' + destLabel + ' に送ります。利用料が発生します。'),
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
        d.citations = [];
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
    controls();
  };
  $('composer').onsubmit = e => { e.preventDefault(); (ctx.thread().running ? enqueueCurrent() : send()).catch(showError); };
  prompt.onkeydown = e => {
    const list = $('suggest');
    const mentionOpen = list?.classList.contains('mention-list');
    if (mentionOpen && !e.isComposing && !composing && e.keyCode !== 229) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActiveMention(activeMention + 1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActiveMention(activeMention - 1); return; }
      if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        const target = list.querySelectorAll('button.mention-item')[activeMention];
        if (target) { e.preventDefault(); target.click(); return; }
      }
      if (e.key === 'Escape') { e.preventDefault(); clearMentionPopup(); list.replaceChildren(); return; }
    }
    const isSend = useModEnter()
      ? (e.key === 'Enter' && (e.metaKey || e.ctrlKey))
      : (e.key === 'Enter' && !e.shiftKey);
    if (isSend && !e.isComposing && !composing && e.keyCode !== 229) {
      e.preventDefault();
      (ctx.thread().running ? enqueueCurrent() : send()).catch(showError);
    }
    if (e.key === 'Escape') {
      clearMentionPopup();
      list?.classList.remove('command-list');
    }
  };
  return { render, renderQueue, fill, attach, quote, cite, modelDialog, thinkingDialog, dirty: () => [...drafts.values()].some(d => d.prompt.trim()) };
}
