import { delimiter, isAbsolute } from 'node:path';

// Shared safe text helpers informed by real-world bugs in Orca and T3 Code:
// - NFC/NFD safe search normalization preserving combining marks that distinguish
//   words (Japanese dakuten/handakuten, Indic/Thai vowel signs) — t3code #60013, orca #65253
// - CJK bare URL boundary splitting so unspaced Japanese/Chinese/Korean prose
//   after a URL is not swallowed into the link — orca #73865 / #73836
// - Detaching short slices from large backing strings in V8 — orca #73843

const NON_ASCII = /[^\x00-\x7f]/;
const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PROSE_URL_TERMINATOR = /[\u3000-\u303f\uff00-\uffef]/;
const URL_START_RE = /https?:\/\/|www\./gi;

// Git environment guards against self-respawning maintenance/lazy-fetch storms
// in partial clones with linked worktrees — t3code #59956.
export const safeGitEnv = Object.freeze({
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'gc.auto',
  GIT_CONFIG_VALUE_1: '0'
});

// Strip empty/relative PATH segments (hermes-agent #174259) so untrusted cwd binaries
// cannot shadow system executables inside child processes.
export function safePathEnv(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  const parts = raw.split(delimiter);
  const abs = [];
  for (let i = 0; i < parts.length; i++) {
    const dir = parts[i];
    if (dir && isAbsolute(dir)) abs.push(dir);
  }
  return abs.join(delimiter);
}

export function normalizeSearchText(value) {
  if (typeof value !== 'string') return '';
  if (!NON_ASCII.test(value)) {
    return value.toLowerCase().replace(/\s+/g, ' ').trim();
  }
  // Keep Japanese dakuten/handakuten (\u3099, \u309a) and non-Arabic vowel signs intact.
  // Fold Latin accents, Turkish dotted I (\u0130 -> i, t3code #62635), variation selectors,
  // and optional Arabic marks (t3code #60013, #62657).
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

// Strip footnote-like markers inside Markdown image alt text so ![alt[^1]](url)
// does not accidentally turn into broken footnote references (t3code #62667).
export function stripImageAltFootnotes(markdown) {
  if (typeof markdown !== 'string' || !markdown.includes('![') || !markdown.includes('[^')) return markdown;
  return markdown.replace(/!\[((?:[^\[\]\\]|\[[^\]]*\])*)\]\(/g, (full, alt) =>
    alt.includes('[^') ? '![' + alt.replace(/\[\^[^\]\s]+\]/g, '') + '](' : full
  );
}

export function normalizePathKey(value) {
  return typeof value === 'string' ? value.normalize('NFC') : '';
}

export function flattenRetainedSlice(value) {
  if (typeof value !== 'string' || value.length === 0) return '';
  // Force V8 to allocate a compact flat string instead of retaining a huge parent.
  return Buffer.from(value, 'utf8').toString('utf8');
}

export function sliceUtf8Tail(text, maxBytes) {
  if (typeof text !== 'string' || maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8');
  let start = Math.max(0, buf.length - maxBytes);
  // Skip UTF-8 continuation bytes (0b10xxxxxx) so we never cut inside a character.
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString('utf8');
}

export function sliceUtf8Head(text, maxBytes) {
  if (typeof text !== 'string' || maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8');
  let end = Math.min(buf.length, maxBytes);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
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

export function splitCjkUrlBoundaries(text) {
  if (typeof text !== 'string' || !text.includes('http') && !text.includes('www.')) return text;
  const cuts = [];
  let last = -1;
  for (const match of text.matchAll(URL_START_RE)) {
    const cut = cjkProseCutIndex(text, match.index + match[0].length);
    if (cut > last) { cuts.push(cut); last = cut; }
  }
  if (!cuts.length) return text;
  let out = '';
  let start = 0;
  for (const cut of cuts) {
    out += text.slice(start, cut) + '\u200b';
    start = cut;
  }
  return out + text.slice(start);
}

// Allocation-free line counter for diff stats (avoids match(/\n/g) arrays).
export function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let count = 0;
  for (let idx = text.indexOf('\n'); idx !== -1; idx = text.indexOf('\n', idx + 1)) count++;
  return count + (text.charCodeAt(text.length - 1) === 10 ? 0 : 1);
}
