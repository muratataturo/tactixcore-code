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
    .normalize('NFKD')
    .replace(/(?=\p{M})(?![\u3099\u309a])[\p{Diacritic}\p{Variation_Selector}\p{scx=Arabic}]/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/\s+/g, ' ')
    .trim();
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
  const cuts = [...text.matchAll(URL_START_RE)]
    .map(match => cjkProseCutIndex(text, match.index + match[0].length))
    .filter((cut, idx, all) => cut !== -1 && all.indexOf(cut) === idx)
    .sort((a, b) => a - b);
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
