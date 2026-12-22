// Browser-safe text helpers matching src/ade/text.mjs for ADE UI rendering & search.
// Informed by Orca #73865 / #73836 (CJK bare URL boundary) and T3 Code #60013 (NFC/NFD search).

const NON_ASCII = /[^\x00-\x7f]/;
const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PROSE_URL_TERMINATOR = /[\u3000-\u303f\uff00-\uffef]/;
const URL_START_RE = /https?:\/\/|www\./gi;

export function normalizeSearchText(value) {
  if (typeof value !== 'string') return '';
  if (!NON_ASCII.test(value)) {
    return value.toLowerCase().replace(/\s+/g, ' ').trim();
  }
  return value
    .replace(/\u0130/g, 'i')
    .normalize('NFKD')
    .replace(/(?=\p{M})(?![\u3099\u309a])[\p{Diacritic}\p{Variation_Selector}\p{scx=Arabic}]/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/\u0307/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripImageAltFootnotes(markdown) {
  if (typeof markdown !== 'string' || !markdown.includes('![') || !markdown.includes('[^')) return markdown;
  return markdown.replace(/!\[((?:[^\[\]\\]|\[[^\]]*\])*)\]\(/g, (full, alt) =>
    alt.includes('[^') ? '![' + alt.replace(/\[\^[^\]\s]+\]/g, '') + '](' : full
  );
}

function cjkProseCutIndex(text, hostStart) {
  let inHost = true;
  let previous = '';
  for (let index = hostStart; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index));
    if (/\s/.test(char) || PROSE_URL_TERMINATOR.test(char)) {
      if (PROSE_URL_TERMINATOR.test(char) && previous) return index;
      break;
    }
    if (inHost && '/?#'.includes(char)) {
      inHost = false;
    }
    const boundary = inHost
      ? /[A-Za-z0-9]/.test(previous)
      : /\p{L}/u.test(previous) && !CJK_LETTER.test(previous);
    if (previous && CJK_LETTER.test(char) && boundary) {
      return index;
    }
    previous = char;
    index += char.length;
  }
  return -1;
}

export function splitCjkUrlToken(text) {
  if (typeof text !== 'string' || (!text.includes('http') && !text.includes('www.'))) return [text];
  const cuts = [];
  let last = -1;
  for (const match of text.matchAll(URL_START_RE)) {
    const cut = cjkProseCutIndex(text, match.index + match[0].length);
    if (cut > last) { cuts.push(cut); last = cut; }
  }
  if (!cuts.length) return [text];
  const parts = [];
  let start = 0;
  for (const cut of cuts) {
    parts.push(text.slice(start, cut));
    start = cut;
  }
  parts.push(text.slice(start));
  return parts;
}

// One-pass inline secret detector & redactor for the composer (t3code #57906).
const SECRET_RE = /(?:-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\n]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-|ant-|or-v1-)?)[A-Za-z0-9_-]{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16})/g;

export function countSecrets(text) {
  if (typeof text !== 'string' || text.length < 16) return 0;
  const matches = text.match(SECRET_RE);
  return matches ? matches.length : 0;
}

export function redactSecrets(text) {
  if (typeof text !== 'string' || text.length < 16) return text;
  return text.replace(SECRET_RE, '[REDACTED_SECRET]');
}

// Ranked fuzzy matcher informed by Pi #13302:
// Anchors a query's leading run of letters/digits at each occurrence so queries
// like `opus55` or `host` don't match scattered letters from unrelated prefix words,
// and tries swapped word+version forms (`55opus` -> `opus55`) whenever they score better.
function alignFrom(query, text, start) {
  const positions = [];
  let next = start;
  for (const ch of query) {
    const idx = text.indexOf(ch, next);
    if (idx === -1) return null;
    positions.push(idx);
    next = idx + 1;
  }
  return positions;
}

function scorePositions(text, positions) {
  let score = 0;
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    if (pos === 0 || /[\s/_\-.]/.test(text[pos - 1])) score += 12;
    if (i > 0) {
      const gap = pos - positions[i - 1];
      score += gap === 1 ? 8 : Math.max(-2, 4 - gap);
    }
  }
  return score - positions[0] * 0.1;
}

function matchSingle(query, text) {
  const direct = alignFrom(query, text, 0);
  if (!direct) return null;
  let best = scorePositions(text, direct);
  const lead = query.match(/^(?:[a-z]+|[0-9]+)/)?.[0];
  if (lead && lead.length > 1 && lead.length < query.length) {
    for (let pos = text.indexOf(lead); pos !== -1; pos = text.indexOf(lead, pos + 1)) {
      const anchored = alignFrom(query, text, pos);
      if (!anchored) break;
      const s = scorePositions(text, anchored);
      if (s > best) best = s;
    }
  }
  return best;
}

export function rankFuzzyMatch(rawQuery, rawCandidate) {
  const q = normalizeSearchText(rawQuery).replace(/\s+/g, '');
  const text = normalizeSearchText(rawCandidate);
  if (!q) return 0;
  let best = matchSingle(q, text);
  const swap = q.match(/^([0-9]+(?:\.[0-9]+)?)([a-z]+)$/) || q.match(/^([a-z]+)([0-9]+(?:\.[0-9]+)?)$/);
  if (swap) {
    const swappedScore = matchSingle(swap[2] + swap[1], text);
    if (swappedScore !== null && (best === null || swappedScore > best)) best = swappedScore;
  }
  return best;
}

// Parse a markdown code-fence info string to label absolute/relative file paths
// or title="..." metadata alongside the language (t3code #60127).
export function parseCodeFenceInfo(rawInfo) {
  if (typeof rawInfo !== 'string') return { lang: 'code', path: null, label: null };
  const trimmed = rawInfo.trim();
  if (!trimmed) return { lang: 'code', path: null, label: null };
  const tokens = trimmed.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const first = tokens[0] ?? 'code';
  let lang = 'code';
  let rest = tokens;
  if (/^[A-Za-z0-9_+#.-]+$/.test(first) && !first.includes('/') && !first.includes('\\') && !first.includes('=')) {
    lang = first;
    rest = tokens.slice(1);
  }
  let path = null;
  for (const tok of rest) {
    if (/^\{[\d,\s-]+\}$/.test(tok)) continue;
    const titleMatch = /^(?:title|file|path)=(["']?)(.+?)\1$/i.exec(tok);
    if (titleMatch) {
      path = titleMatch[2].trim();
      break;
    }
    const clean = tok.replace(/^["']|["']$/g, '');
    if (
      /^(?:\/|\.\.?\/|[A-Za-z]:[\\/])/.test(clean)
      || (clean.includes('/') && !/^https?:\/\//i.test(clean))
      || /^[\w.\[\]()-]+\.[A-Za-z0-9]{1,8}$/.test(clean)
    ) {
      path = clean;
      break;
    }
  }
  if (!path) return { lang, path: null, label: null };
  const label = path.split(/[\\/]/).filter(Boolean).at(-1) || path;
  return { lang, path, label };
}

// Trim a shared leading space/tab margin from copied terminal output using a
// single pass over the split rows, leaving unindented or blank selections intact (orca #74035).
export function trimCommonIndent(text) {
  if (typeof text !== 'string' || !text.length) return '';
  const rows = text.split('\n');
  let margin = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row.length) continue;
    let j = 0;
    while (j < row.length && (row[j] === ' ' || row[j] === '\t')) j++;
    if (j === row.length) continue;
    if (j === 0) return text;
    if (j < margin) margin = j;
  }
  if (!Number.isFinite(margin) || margin === 0) return text;
  for (let i = 0; i < rows.length; i++) {
    rows[i] = rows[i].length > margin ? rows[i].slice(margin) : '';
  }
  return rows.join('\n');
}

// Allocation-free line counter for diff rendering (avoids match(/\n/g) arrays).
export function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let count = 0;
  for (let idx = text.indexOf('\n'); idx !== -1; idx = text.indexOf('\n', idx + 1)) count++;
  return count + (text.charCodeAt(text.length - 1) === 10 ? 0 : 1);
}

// Parse safe workspace-relative file:line(:col) or path(line,col) references in terminal/check output,
// including quoted/spaced paths, paths after parenthesised notes (t3code #62696), error-code lines (#62655),
// route brackets (#62666), and extensionless ls -F entries (orca #76643).
const TERMINAL_FILE_LINK_RE = /(^|[\s(['"`])(?:(["'])((?:\.\/)?[A-Za-z0-9._\-\[\]() ]+(?:\/[A-Za-z0-9._\-\[\]() ]+)*(?:\.[A-Za-z0-9]{1,10}|))(?:\*|@)?(?::(\d{1,6})(?::(\d{1,5}))?|\((\d{1,6}),(\d{1,5})\))\2|(["'])((?:\.\/)?[A-Za-z0-9._\-\[\]() ]+(?:\/[A-Za-z0-9._\-\[\]() ]+)*(?:\.[A-Za-z0-9]{1,10}))\8(?:\*|@)?(?::(\d{1,6})(?::(\d{1,5}))?|\((\d{1,6}),(\d{1,5})\))|((?:\.\/)?(?:[A-Za-z0-9._\-\[\]]+(?:\/[A-Za-z0-9._\-\[\] ]+)*\.[A-Za-z0-9]{1,10}|Makefile|Dockerfile|Jenkinsfile|LICENSE|README|Procfile|Gemfile|Rakefile))(?:\*|@)?(?::(\d{1,6})(?::(\d{1,5}))?|\((\d{1,6}),(\d{1,5})\)))(?=$|[\s)'"`,;:\]])/g;
const PAREN_NOTE_SPACED_LINK_RE = /(\)\s+)((?:\.\/)?[A-Za-z0-9._\-\[\]]+(?: [A-Za-z0-9._\-\[\]]+){1,2}(?:\/[A-Za-z0-9._\-\[\] ]+)+\.[A-Za-z0-9]{1,10})(?:\*|@)?(?::(\d{1,6})(?::(\d{1,5}))?|\((\d{1,6}),(\d{1,5})\))(?=$|[\s)'"`,;:\]])/g;
const SENSITIVE_LINK_RE = /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.ssh(?:\/|$)|id_rsa|id_ed25519|credentials(?:\.|$))|\.(?:pem|key|p12|pfx)$/i;
const ENCODED_TRAVERSAL_RE = /%2e%2e|%2f|%5c|\0/i;
const MAX_LINKIFY_BYTES = 128 * 1024;
const MAX_FILE_LINKS = 200;

export function parseTerminalFileLinks(text) {
  if (typeof text !== 'string' || !text.length) return [];
  if (!text.includes(':') && !text.includes('(')) return [{ type: 'text', text }];
  const scanLimit = text.length > MAX_LINKIFY_BYTES ? MAX_LINKIFY_BYTES : text.length;
  const hay = scanLimit === text.length ? text : text.slice(0, scanLimit);
  const segments = [];
  let lastIndex = 0;
  let links = 0;
  const rawLinks = [];
  if (hay.includes(') ')) {
    PAREN_NOTE_SPACED_LINK_RE.lastIndex = 0;
    for (let m = PAREN_NOTE_SPACED_LINK_RE.exec(hay); m !== null && rawLinks.length < MAX_FILE_LINKS; m = PAREN_NOTE_SPACED_LINK_RE.exec(hay)) {
      const start = m.index + m[1].length;
      const rawPath = m[2];
      const isParen = m[5] !== undefined;
      const lineStr = m[3] ?? m[5];
      const colStr = m[4] ?? m[6];
      const lineNum = Number(lineStr);
      const colNum = colStr ? Number(colStr) : null;
      const normalized = (rawPath.startsWith('./') ? rawPath.slice(2) : rawPath).trim();
      if (!Number.isInteger(lineNum) || lineNum < 1) continue;
      if (!normalized || normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\\')) continue;
      if (ENCODED_TRAVERSAL_RE.test(normalized) || SENSITIVE_LINK_RE.test(normalized)) continue;
      const token = rawPath + (isParen ? `(${lineStr},${colStr})` : ':' + lineStr + (colStr ? ':' + colStr : ''));
      rawLinks.push({ start, end: start + token.length, token, path: normalized, line: lineNum, col: colNum });
    }
  }
  TERMINAL_FILE_LINK_RE.lastIndex = 0;
  for (let m = TERMINAL_FILE_LINK_RE.exec(hay); m !== null && links < MAX_FILE_LINKS; m = TERMINAL_FILE_LINK_RE.exec(hay)) {
    const prefix = m[1];
    let rawPath, lineStr, colStr, token, isParenFormat = false;
    if (m[3] !== undefined) {
      rawPath = m[3];
      isParenFormat = m[6] !== undefined;
      lineStr = m[4] ?? m[6]; colStr = m[5] ?? m[7];
      token = rawPath + (isParenFormat ? `(${lineStr},${colStr})` : ':' + lineStr + (colStr ? ':' + colStr : ''));
    } else if (m[9] !== undefined) {
      rawPath = m[9];
      isParenFormat = m[12] !== undefined;
      lineStr = m[10] ?? m[12]; colStr = m[11] ?? m[13];
      token = m[8] + rawPath + m[8] + (isParenFormat ? `(${lineStr},${colStr})` : ':' + lineStr + (colStr ? ':' + colStr : ''));
    } else {
      rawPath = m[14];
      isParenFormat = m[17] !== undefined;
      lineStr = m[15] ?? m[17]; colStr = m[16] ?? m[18];
      token = rawPath + (isParenFormat ? `(${lineStr},${colStr})` : ':' + lineStr + (colStr ? ':' + colStr : ''));
      if (rawPath.includes(' ') && !rawPath.includes('/')) continue;
    }
    const lineNum = Number(lineStr);
    const colNum = colStr ? Number(colStr) : null;
    if (!Number.isInteger(lineNum) || lineNum < 1) continue;
    const quoteOffset = m[3] !== undefined ? 1 : 0;
    const start = m.index + prefix.length + quoteOffset;
    if (start >= 2 && hay[start - 1] === '/' && hay[start - 2] === '/') continue;
    if (start >= 3 && hay.slice(Math.max(0, start - 8), start).includes('://')) continue;
    const normalized = (rawPath.startsWith('./') ? rawPath.slice(2) : rawPath).trim();
    if (!normalized || normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\\')) continue;
    if (ENCODED_TRAVERSAL_RE.test(normalized) || SENSITIVE_LINK_RE.test(normalized)) continue;
    if (rawPath.includes(' ') && m[3] === undefined && m[9] === undefined && /\s{2,}|(?:^|\/)\s|\s(?:\/|$)/.test(rawPath)) continue;
    const end = start + token.length;
    if (rawLinks.some(r => start < r.end && end > r.start)) continue;
    rawLinks.push({ start, end, token, path: normalized, line: lineNum, col: colNum });
    links++;
  }
  if (!rawLinks.length) return [{ type: 'text', text }];
  rawLinks.sort((a, b) => a.start - b.start);
  for (let i = 0; i < rawLinks.length && i < MAX_FILE_LINKS; i++) {
    const item = rawLinks[i];
    if (item.start < lastIndex) continue;
    if (item.start > lastIndex) segments.push({ type: 'text', text: text.slice(lastIndex, item.start) });
    segments.push({ type: 'link', text: item.token, path: item.path, line: item.line, col: item.col });
    lastIndex = item.end;
  }
  if (lastIndex < text.length) segments.push({ type: 'text', text: text.slice(lastIndex) });
  return segments;
}

// Parse optional :line(:col) suffix in Quick Open queries (e.g. `host.mjs:42:5`).
export function parseFileJumpQuery(raw) {
  if (typeof raw !== 'string') return { pathQuery: '', line: undefined, col: undefined };
  const trimmed = raw.trim();
  const match = /^(.+?):(\d{1,6})(?::(\d{1,5}))?$/.exec(trimmed);
  if (!match) return { pathQuery: trimmed, line: undefined, col: undefined };
  const line = Number(match[2]);
  const col = match[3] ? Number(match[3]) : undefined;
  return {
    pathQuery: match[1].trim(),
    line: Number.isInteger(line) && line > 0 ? line : undefined,
    col: col !== undefined && Number.isInteger(col) && col > 0 ? col : undefined
  };
}

// Distinguish duplicate file search hits sharing the same basename by surfacing
// the shortest disambiguating directory context (t3code #60690).
export function disambiguateFilePaths(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const counts = new Map();
  for (let i = 0; i < items.length; i++) {
    const p = items[i].path || '';
    const slash = p.lastIndexOf('/');
    const base = slash >= 0 ? p.slice(slash + 1) : p;
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return items.map(item => {
    const p = item.path || '';
    const slash = p.lastIndexOf('/');
    const base = slash >= 0 ? p.slice(slash + 1) : p;
    const dir = slash >= 0 ? p.slice(0, slash) : '';
    const duplicate = (counts.get(base) ?? 0) > 1;
    const detail = [item.repo, duplicate ? (dir || '.') : dir].filter(Boolean).join(' · ');
    return { ...item, name: base, dir, detail, duplicate };
  });
}

// Localized byte formatter for storage/compaction readouts (t3code #60708/#60709).
export function formatBytesJa(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return Math.round(n).toLocaleString('ja-JP') + ' B';
  if (n < 1024 * 1024) return (n / 1024).toLocaleString('ja-JP', { maximumFractionDigits: 1 }) + ' KiB';
  return (n / (1024 * 1024)).toLocaleString('ja-JP', { maximumFractionDigits: 2 }) + ' MiB';
}

// Compute O(N) common-prefix/suffix inline highlights for paired remove+add
// diff chunks. Works cleanly on CJK text (no whitespace-only tokenizer bias)
// and skips oversized/mismatched blocks to keep diff rendering snappy.
export function diffInlineLines(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string' || oldText === newText) return null;
  if (!oldText.length || !newText.length || oldText.length > 4000 || newText.length > 4000) return null;
  const oldLines = oldText.includes('\n') ? (oldText.endsWith('\n') ? oldText.slice(0, -1).split('\n') : oldText.split('\n')) : [oldText];
  const newLines = newText.includes('\n') ? (newText.endsWith('\n') ? newText.slice(0, -1).split('\n') : newText.split('\n')) : [newText];
  if (oldLines.length !== newLines.length || oldLines.length > 60) return null;
  const left = [];
  const right = [];
  let anyChanged = false;
  for (let i = 0; i < oldLines.length; i++) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b || a.length > 600 || b.length > 600) {
      left.push([{ text: a, changed: false }]);
      right.push([{ text: b, changed: false }]);
      continue;
    }
    let p = 0;
    const minLen = Math.min(a.length, b.length);
    while (p < minLen && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    let s = 0;
    while (s < minLen - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
    const aMid = a.slice(p, a.length - s);
    const bMid = b.slice(p, b.length - s);
    if (!aMid && !bMid) {
      left.push([{ text: a, changed: false }]);
      right.push([{ text: b, changed: false }]);
      continue;
    }
    anyChanged = true;
    const prefix = p ? a.slice(0, p) : '';
    const suffix = s ? a.slice(a.length - s) : '';
    left.push([
      ...(prefix ? [{ text: prefix, changed: false }] : []),
      ...(aMid ? [{ text: aMid, changed: true }] : []),
      ...(suffix ? [{ text: suffix, changed: false }] : [])
    ]);
    right.push([
      ...(prefix ? [{ text: prefix, changed: false }] : []),
      ...(bMid ? [{ text: bMid, changed: true }] : []),
      ...(suffix ? [{ text: suffix, changed: false }] : [])
    ]);
  }
  return anyChanged ? { left, right, trailingNewlineOld: oldText.endsWith('\n'), trailingNewlineNew: newText.endsWith('\n') } : null;
}

// Parse and clamp a 1-indexed line number for Go-to-Line jumps.
export function clampLineNumber(raw, maxLines = Infinity) {
  const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(num)) return null;
  const int = Math.floor(num);
  if (int < 1) return 1;
  if (Number.isFinite(maxLines) && maxLines >= 1 && int > maxLines) return maxLines;
  return int;
}

// Pair adjacent remove+add chunks into side-by-side rows while preserving partIndex
// for partial hunk approval and inline review comments.
export function buildDiffRows(parts) {
  const rows = [];
  let old = 1, next = 1;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const n = countLines(part.text);
    if (part.kind === 'same') {
      rows.push({
        kind: 'same',
        left: { line: old, count: n, text: part.text, partIndex: i },
        right: { line: next, count: n, text: part.text, partIndex: i }
      });
      old += n;
      next += n;
    } else if (part.kind === 'remove') {
      const nextPart = parts[i + 1];
      if (nextPart && nextPart.kind === 'add') {
        const rn = countLines(nextPart.text);
        rows.push({
          kind: 'change',
          left: { line: old, count: n, text: part.text, partIndex: i },
          right: { line: next, count: rn, text: nextPart.text, partIndex: i + 1 }
        });
        old += n;
        next += rn;
        i++;
      } else {
        rows.push({
          kind: 'remove',
          left: { line: old, count: n, text: part.text, partIndex: i },
          right: null
        });
        old += n;
      }
    } else {
      rows.push({
        kind: 'add',
        left: null,
        right: { line: next, count: n, text: part.text, partIndex: i }
      });
      next += n;
    }
  }
  return rows;
}

// Bound large diff payloads so rendering massive cached diffs never freezes
// or crashes the tab (t3code #60737). Counts full totals in a single pass.
export function capDiffParts(parts, maxParts = 240, maxLines = 2000) {
  if (!Array.isArray(parts) || !parts.length) {
    return { parts: [], truncated: false, shownLines: 0, totalLines: 0, added: 0, removed: 0, omittedParts: 0 };
  }
  const visible = [];
  let shownLines = 0, totalLines = 0, added = 0, removed = 0, omittedParts = 0, truncated = false;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const n = countLines(part.text);
    totalLines += n;
    if (part.kind === 'add') added += n;
    else if (part.kind === 'remove') removed += n;
    if (truncated) { omittedParts++; continue; }
    if (visible.length >= maxParts || (visible.length > 0 && shownLines + n > maxLines)) {
      truncated = true;
      omittedParts++;
      continue;
    }
    if (shownLines + n > maxLines && maxLines > 0) {
      let cut = -1, lines = 0;
      for (let j = 0; j < part.text.length; j++) {
        if (part.text.charCodeAt(j) === 10) {
          lines++;
          if (lines === maxLines) { cut = j + 1; break; }
        }
      }
      visible.push({ ...part, text: cut > 0 ? part.text.slice(0, cut) : part.text });
      shownLines += maxLines;
      truncated = true;
      continue;
    }
    visible.push(part);
    shownLines += n;
  }
  return { parts: visible, truncated, shownLines, totalLines, added, removed, omittedParts };
}

// Parse complete SSE frames from a streaming text buffer while keeping any
// trailing incomplete frame for the next chunk (ignores comment keepalives).
export function parseSseChunks(buffer) {
  const events = [];
  let start = 0;
  for (let sep = buffer.indexOf('\n\n', start); sep !== -1; sep = buffer.indexOf('\n\n', start)) {
    const block = buffer.slice(start, sep);
    start = sep + 2;
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) {
        const value = line.slice(5).trimStart();
        data += data ? '\n' + value : value;
      }
    }
    if (!data) continue;
    try { events.push(JSON.parse(data)); } catch { /* ignore malformed frame */ }
  }
  return { events, rest: buffer.slice(start) };
}
