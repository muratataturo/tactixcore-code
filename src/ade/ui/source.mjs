import { h, showError, skipShortcut } from './render.mjs';

function countSplitLines(text) {
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

const TOKEN_RE = /\/\/[^\n]*|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\b(?:\d+(?:\.\d+)?|[a-zA-Z_$][\w$]*)\b/g;

const words = new Set(('async await break case catch class const continue default def delete do elif else enum except export ' +
  'extends finally for from function if import in instanceof interface let new of pass raise return static switch this throw try type var while with yield').split(' '));

// A small, bounded lexical preview. All source bytes stay text nodes, including
// strings that look like markup. Unrecognized formats remain plain text.
function tokens(file) {
  const { path, text } = file;
  if (text.length > 64000 || !/\.(?:[cm]?js|jsx|tsx?|py|json)$/i.test(path)) return text;
  const pieces = [];
  let end = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const token = m[0];
    let kind;
    if (/^[/#]/.test(token)) kind = 'comment';
    else if (/^['"]/.test(token)) kind = 'string';
    else if (/^\d|^(?:true|false|null|False|True|None|undefined)$/.test(token)) kind = 'literal';
    else if (words.has(token)) kind = 'keyword';
    if (!kind) continue;
    pieces.push(text.slice(end, m.index), h('span', 'syntax-' + kind, token));
    end = m.index + token.length;
    if (pieces.length > 10000) return text;
  }
  return [...pieces, text.slice(end)];
}

function gutter(text) {
  const length = countSplitLines(text);
  if (length <= 0 || length > 8000) return '';
  let out = '1';
  for (let i = 2; i <= length; i++) out += '\n' + i;
  return out;
}

export function source(file, targetLine) {
  const pre = h('pre', 'file-source', tokens(file));
  const box = h('div', 'source', h('pre', { class: 'numbers', 'aria-hidden': true }, gutter(file.text)), pre);
  if (Number.isInteger(targetLine) && targetLine > 0) {
    requestAnimationFrame(() => {
      if (!box.isConnected) return;
      const lineHeight = parseFloat(getComputedStyle(pre).lineHeight) || 20.4;
      box.scrollTop = Math.max(0, (targetLine - 4) * lineHeight);
    });
  }
  return box;
}

export function selection(file) {
  const selected = document.getSelection();
  const root = document.querySelector('#panel .file-source');
  if (!root || !selected?.rangeCount || selected.isCollapsed) return;
  const range = selected.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = countSplitLines(prefix.toString());
  const excerpt = range.toString().replace(/\n$/, '');
  const end = start + countSplitLines(excerpt) - 1;
  return file.path + '#L' + start + (end !== start ? '-L' + end : '') + '\n' + excerpt;
}

export function editor(text, onInput, submit) {
  // Leave pure LF files untouched when normalizing line endings (orca #74069).
  const crlf = text.includes('\r\n') && !/(^|[^\r])\n/.test(text);
  const initialText = text.includes('\r') && !crlf ? text.replace(/\r\n?/g, '\n') : text;
  const nums = h('pre', { class: 'numbers', 'aria-hidden': true }, gutter(initialText));
  const cursor = h('div', 'cursor');
  let tabMovesFocus = false;
  const input = h('textarea', {
    'aria-label': 'ファイルを編集', spellcheck: 'false', autocomplete: 'off', class: 'editor', wrap: 'off',
    onscroll: () => { nums.scrollTop = input.scrollTop; },
    oninput: changed, onkeyup: locate, onclick: locate, onselect: locate,
    onkeydown: e => {
      if (skipShortcut(e)) return;
      if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 's' || e.code === 'KeyS')) { e.preventDefault(); submit().catch(showError); }
      if (e.key === 'Escape') tabMovesFocus = true;
      if (e.key === 'Tab' && !tabMovesFocus) {
        e.preventDefault();
        if (e.shiftKey) {
          const lineStart = input.value.lastIndexOf('\n', input.selectionStart - 1) + 1;
          const prefix = input.value.slice(lineStart, lineStart + 2);
          if (prefix === '  ' || prefix.startsWith('\t')) {
            const removeLen = prefix.startsWith('\t') ? 1 : 2;
            const newPos = Math.max(lineStart, input.selectionStart - removeLen);
            input.setRangeText('', lineStart, lineStart + removeLen, 'preserve');
            input.setSelectionRange(newPos, newPos);
            changed();
          }
        } else {
          input.setRangeText('  ', input.selectionStart, input.selectionEnd, 'end');
          changed();
        }
      }
    },
    onblur: () => { tabMovesFocus = false; }
  });
  function changed() {
    onInput(crlf ? input.value.replaceAll('\n', '\r\n') : input.value);
    const rows = gutter(input.value);
    if (nums.textContent !== rows) nums.textContent = rows;
    nums.scrollTop = input.scrollTop;
    locate();
  }
  function locate() {
    const before = input.value.slice(0, input.selectionStart);
    cursor.textContent = '行 ' + before.split('\n').length + ' ・ 列 ' + (before.length - before.lastIndexOf('\n'))
      + (crlf ? '　CRLF' : '　LF') + '　　Esc → Tab で移動';
  }
  input.value = initialText;
  locate();
  requestAnimationFrame(() => { if (input.isConnected) input.focus({ preventScroll: true }); });
  return h('div', 'editor-frame', nums, input, cursor);
}
