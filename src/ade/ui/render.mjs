import { marked } from '/marked.mjs';
import { icon } from './icons.mjs';
import { splitCjkUrlToken, parseCodeFenceInfo, stripImageAltFootnotes } from './text.mjs';

export const $ = id => document.getElementById(id);
// WebKit can clear isComposing on the Enter that confirms an IME candidate.
// Also leave keystrokes claimed by a nested widget with the widget.
export function skipShortcut(e) {
  return e.isComposing || e.keyCode === 229 || e.defaultPrevented;
}

function appendChildren(parent, list) {
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c == null || c === false) continue;
    if (Array.isArray(c)) appendChildren(parent, c);
    else parent.append(c instanceof Node ? c : String(c));
  }
}

export function h(tag, props = {}, ...children) {
  const item = document.createElement(tag);
  if (typeof props === 'string') props = { class: props };
  for (const [key, value] of Object.entries(props ?? {})) {
    if (typeof value === 'function') item.addEventListener(key.slice(2), event => {
      try { Promise.resolve(value(event)).catch(showError); } catch (error) { showError(error); }
    });
    else if (key === 'disabled' || key === 'hidden' || key === 'checked' || key === 'selected' || key === 'readOnly') item[key] = !!value;
    else if (value != null) item.setAttribute(key, String(value));
  }
  if (children.length) appendChildren(item, children);
  return item;
}

export function button(label, symbol, onclick, cls = 'btn', props = {}) {
  return h('button', { type: 'button', class: cls, onclick, ...props }, symbol && icon(symbol), label);
}

export function tool(label, symbol, onclick, cls = 'tool', props = {}) {
  return h('button', { type: 'button', title: label, 'aria-label': label, class: cls, onclick, ...props }, icon(symbol, 17));
}

let toastTimer;
export function notify(text, error = false) {
  clearTimeout(toastTimer);
  const el = h('div', { class: 'toast' + (error ? ' warn' : ''), role: error ? 'alert' : 'status' }, icon(error ? 'info' : 'check'), text);
  $('toasts').replaceChildren(el);
  toastTimer = setTimeout(() => { toastTimer = undefined; el.remove(); }, error ? 5600 : 3000);
}

export function showError(error) {
  if (error?.name !== 'AbortError') notify(error?.display ?? '操作を完了できませんでした。接続を確認してください。', true);
}

export function fail(display) { throw Object.assign(new Error(display), { display }); }

export async function copy(text) {
  try { await navigator.clipboard.writeText(text); notify('コピーしました'); }
  catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    notify(denied
      ? 'クリップボードへのアクセスが拒否されました。ブラウザ権限を確認するか、文字を選択してコピーしてください。'
      : 'コピーできません。文字を選択してコピーしてください。', true);
  }
}

export const time = at => new Date(at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hour12: false });

export function duration(ms) {
  return ms < 60000 ? (ms < 1000 ? '<1' : Math.round(ms / 1000)) + '秒'
    : Math.floor(ms / 60000) + '分' + Math.floor(ms % 60000 / 1000) + '秒';
}

export function select(label, options, value, onchange) {
  return h('select', { 'aria-label': label, onchange: e => onchange?.(e.target.value) },
    options.map(o => h('option', { value: o.value, disabled: o.disabled, selected: value === o.value }, o.text)));
}

export function modal(title, body, cls = '') {
  const box = $('dialog');
  const opener = !box.open && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
    ? document.activeElement : null;
  const close = () => box.close();
  box.className = cls;
  box.replaceChildren(h('header', 'dialog-head', h('h2', { id: 'dialog-title' }, title),
    tool('閉じる', 'close', close)), body);
  if (!box.open) box.showModal();
  const focus = box.querySelector('[autofocus]');
  if (focus) { focus.focus(); focus.select?.(); }
  // Support 1-9 number key shortcuts for choice dialogs when not typing in an input.
  const onKey = e => {
    if (skipShortcut(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    if (/^[1-9]$/.test(e.key)) {
      const choices = [...box.querySelectorAll('button.choice:not(:disabled)')];
      const target = choices[Number(e.key) - 1];
      if (target) { e.preventDefault(); target.click(); }
    }
  };
  box.addEventListener('keydown', onKey);
  box.addEventListener('close', () => {
    box.removeEventListener('keydown', onKey);
    if (!box.open && opener?.isConnected) opener.focus();
  }, { once: true });
  return close;
}

export function ask({ title, detail, submit, initial, placeholder = '', multiline = false }) {
  return new Promise(resolve => {
    const box = $('dialog');
    const field = initial === undefined ? null : h(multiline ? 'textarea' : 'input',
      { 'aria-label': title, placeholder, autofocus: '', required: '', maxlength: multiline ? 16000 : 600 });
    if (field) field.value = initial;
    let settled = false;
    // A menu can close and open a new prompt on the same dialog in one
    // click. Its queued close event does not cancel the new prompt.
    function dismissed() {
      if (box.open || settled) return;
      settled = true;
      box.removeEventListener('close', dismissed);
      resolve(null);
    }
    const close = modal(title, h('form', { class: 'dialog-body', onsubmit: e => {
      e.preventDefault();
      if (settled) return;
      if (field && !field.value.trim()) return;
      const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
      if (submitBtn?.disabled) return;
      settled = true;
      box.removeEventListener('close', dismissed);
      resolve(field ? field.value.trim() : true);
      close();
    } }, detail && h('div', 'dialog-info', detail), field,
    h('div', 'actions end', button('キャンセル', null, () => close()), h('button', { class: 'btn primary', type: 'submit' }, submit))));
    box.addEventListener('close', dismissed);
  });
}

function inline(tokens) {
  return (tokens ?? []).map(t => {
    if (t.type === 'codespan') return h('code', '', t.text);
    if (t.type === 'strong' || t.type === 'em' || t.type === 'del') return h(t.type, '', inline(t.tokens));
    if (t.type === 'br') return h('br');
    if (t.type === 'link' || t.type === 'image') {
      // Network resources are never fetched just because a model mentioned them.
      // Split bare autolinks before glued CJK prose (e.g. `https://example.comを確認`)
      // so Japanese/Chinese/Korean text is not swallowed into the URL (orca #73865).
      const isBareAutolink = t.type === 'link' && (t.text === t.href || t.raw === t.href);
      if (isBareAutolink) {
        const parts = splitCjkUrlToken(t.href);
        if (parts.length > 1) {
          const [cleanUrl, ...rest] = parts;
          return [h('span', 'reference', cleanUrl, ' ', h('code', '', cleanUrl)), rest.join('')];
        }
      }
      return h('span', 'reference', t.text, ' ', h('code', '', t.href));
    }
    return t.tokens ? inline(t.tokens) : t.text ?? t.raw;
  });
}

function renderBlocks(tokens) {
  if (!tokens?.length) return [];
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const node = block(tokens[i]);
    if (node !== null) out.push(node);
  }
  return out;
}

function block(t) {
  switch (t.type) {
    case 'space': return null;
    case 'hr': return h('hr');
    case 'heading': return h('h' + Math.min(5, Math.max(3, t.depth)), '', inline(t.tokens));
    case 'code': {
      const info = parseCodeFenceInfo(t.lang);
      return h('div', 'fence', h('div', 'fence-head',
        h('span', 'fence-meta',
          h('span', 'fence-lang', info.lang),
          info.label && h('span', { class: 'fence-file truncate', title: info.path }, info.label)),
        tool('コードをコピー', 'copy', () => copy(t.text))), h('pre', '', h('code', '', t.text)));
    }
    case 'blockquote': return h('blockquote', '', renderBlocks(t.tokens));
    case 'table': {
      const row = (cells, tag) => h('tr', '', cells.map(c => h(tag, '', inline(c.tokens))));
      return h('div', 'table-wrap', h('table', '', h('thead', '', row(t.header, 'th')),
        h('tbody', '', t.rows.map(r => row(r, 'td')))));
    }
    case 'list': return h(t.ordered ? 'ol' : 'ul', '', t.items.map(item =>
      h('li', '', item.task ? (item.checked ? '☑ ' : '☐ ') : '', renderBlocks(item.tokens))));
    case 'text': return t.tokens ? inline(t.tokens) : t.text;
    default: return h('p', '', t.tokens ? inline(t.tokens) : t.text ?? t.raw);
  }
}

export function markdown(text) {
  if (text.length > 100000) return h('pre', 'raw', text);
  try { return h('div', 'prose', renderBlocks(marked.lexer(stripImageAltFootnotes(text), { gfm: true, breaks: true }))); }
  catch { return h('pre', 'raw', text); }
}

// Render a verified report as an inert reading view. An HTML template never
// executes the source. Construct an allowlisted tree with no URL attributes.
export function readingView(text) {
  const template = h('template');
  template.innerHTML = text;
  const tags = new Set('article section h1 h2 h3 h4 h5 h6 p em strong blockquote pre code ul ol li br hr table thead tbody tr td th span b i div'.split(' '));
  let remaining = 20000;
  function render(n, depth) {
    if (--remaining < 0 || depth > 48) throw new Error();
    if (n.nodeType === Node.TEXT_NODE) return n.nodeValue;
    if (n.nodeType !== Node.ELEMENT_NODE || ['style', 'script', 'iframe', 'object', 'svg', 'form', 'template'].includes(n.localName)) return '';
    const content = [...n.childNodes].map(child => render(child, depth + 1));
    return tags.has(n.localName) ? h(n.localName, '', content) : content;
  }
  try { return h('article', 'prose report', [...template.content.childNodes].map(n => render(n, 0))); }
  catch { return h('pre', 'raw', text); }
}

export function empty(title, text, ...actions) {
  return h('div', 'empty', h('h3', '', title), h('p', '', text), ...actions);
}

// Guard browser storage access so a full quota or private-browsing block never
// breaks sending messages, switching threads, or persisting UI prefs (hermes-agent #173287).
export function storageGet(kind, key) {
  try { return globalThis[kind]?.getItem(key) ?? null; }
  catch { return null; }
}
export function storageSet(kind, key, value) {
  try { globalThis[kind]?.setItem(key, value); return true; }
  catch { return false; }
}
export function storageRemove(kind, key) {
  try { globalThis[kind]?.removeItem(key); return true; }
  catch { return false; }
}
