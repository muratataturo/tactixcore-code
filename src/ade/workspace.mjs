import {
  chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { diffLines } from 'diff';
import { workspacePolicy, credential, maxFileSize, privateName } from '../workspace-policy.mjs';
import { digest } from '../analysis-plan.mjs';
import { AdeError, ensure } from './errors.mjs';
import { safeGitEnv, safePathEnv, normalizeSearchText } from './text.mjs';

const deniedName = /^(?:secrets?|credentials?|id_(?:rsa|dsa|ecdsa|ed25519)|dist|coverage|vendor)(?:$|[._-])|\.(?:env|keystore|der|cer|crt|log|sqlite3|bak|node|wasm)$/i;
const unsafeText = /(?:\b(?:gh[pousr]_|github_pat_|sk-(?:proj-|ant-)?)[a-z0-9_-]{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}|-----BEGIN [^-\n]*PRIVATE KEY-----)/i;

export function allowedText(text) {
  return typeof text === 'string' && !text.includes('\0') && !credential.test(text) && !unsafeText.test(text);
}

function validName(name) {
  return name && name !== '.' && name !== '..' && !/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) && allowedText(name)
    && !privateName.test(name) && !deniedName.test(name);
}

function validPath(path) {
  return typeof path === 'string' && path.length <= 600 && !isAbsolute(path)
    && path.split('/').length <= 28 && path.split('/').every(validName);
}

function fileError() {
  return new AdeError('FILE_UNAVAILABLE', '作業領域内の保護されていない UTF-8 ファイルを選んでください。上限は256 KiBです。');
}

function git(root, args, maxBuffer = 1024 * 1024) {
  // Only the fixed queries below and an explicit, local worktree creation
  // reach Git. No prompts, hooks, pagers, remote operations or user commands.
  // Disable auto-maintenance / auto-gc and lazy fetches so partial clones with
  // linked worktrees cannot enter a self-respawning maintenance storm (t3code #59956).
  return execFileSync('git', ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' +
    (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'submodule.recurse=false', ...args], {
    cwd: root, shell: false, timeout: 20000, maxBuffer, stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: safePathEnv(process.env.PATH), SystemRoot: process.env.SystemRoot, LANG: 'C', GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', ...safeGitEnv }
  });
}

function checkedText(data) {
  if (data.length > maxFileSize || !isUtf8(data)) throw fileError();
  const text = data.toString('utf8');
  if (!allowedText(text)) throw fileError();
  return text;
}

export function changes(before, after) {
  // Fast-path identical and one-sided diffs (new/deleted files) so diffLines
  // never allocates tables for empty comparisons (orca #74005).
  const left = before ?? '', right = after ?? '';
  if (left === right) return left.length ? [{ kind: 'same', text: left }] : [];
  if (!left.length) return [{ kind: 'add', text: right }];
  if (!right.length) return [{ kind: 'remove', text: left }];
  // Bound work on dissimilar generated files. A full replacement still shows
  // every byte of the proposed edit when the line algorithm hits its limit.
  const parts = diffLines(left, right, { timeout: 100, maxEditLength: 1500 })
    ?? [{ removed: true, value: left }, { added: true, value: right }];
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.value.length) out.push({ kind: p.added ? 'add' : p.removed ? 'remove' : 'same', text: p.value });
  }
  return out;
}

export function openWorkspace(directory, { envFile, profile, protectedPaths = [] } = {}) {
  const policy = workspacePolicy(directory, envFile, [profile, ...protectedPaths]);
  const { root } = policy;
  ensure(statSync(root).isDirectory());
  function locate(path, options) {
    if (!validPath(path) && !(path === '' && options?.directoryOnly)) throw fileError();
    try {
      if (realpathSync(root) !== root) throw fileError();
      const full = policy.check(path, { ...options, metadataOnly: true });
      if (relative(root, full).split(sep).join('/') !== path) throw fileError();
      return full;
    } catch { throw fileError(); }
  }
  function browse(path = '', filter = '', offset = 0) {
    ensure(typeof filter === 'string' && filter.length <= 600 && Number.isSafeInteger(offset) && offset >= 0);
    locate(path, { directoryOnly: true });
    const search = normalizeSearchText(filter);
    const raw = policy.list(path, Infinity);
    const prefix = path ? path + '/' : '';
    const sorted = [];
    for (let i = 0; i < raw.length; i++) {
      const name = raw[i];
      const directory = name.endsWith('/');
      const cleanName = directory ? name.slice(0, -1) : name;
      if (!validName(cleanName)) continue;
      if (search && !normalizeSearchText(name).includes(search)) continue;
      sorted.push({ path: prefix + cleanName, directory });
    }
    sorted.sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path));
    return { items: sorted.slice(offset, offset + 200), total: sorted.length };
  }
  const list = path => browse(path).items;
  function read(path, optional = false) {
    const full = locate(path, { create: optional });
    if (optional && !lstatSync(full, { throwIfNoEntry: false })) return { path, text: null, sha: null };
    try {
      const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > maxFileSize || stat.nlink !== 1 || realpathSync(full) !== full) throw fileError();
        const text = checkedText(readFileSync(fd));
        return { path, text, sha: digest(text) };
      } finally { closeSync(fd); }
    } catch { throw fileError(); }
  }
  function draft(path, text, expected) {
    ensure(allowedText(text) && Buffer.byteLength(text) <= maxFileSize && Buffer.from(text).toString() === text,
      'CONTENT_REJECTED', '内容に保護対象の文字列があるか、サイズが上限を超えています。');
    ensure(validPath(path) && !/(?:^|\/)\.github(?:\/|$)/i.test(path), 'PROTECTED', 'この場所は編集対象外です。');
    const file = read(path, true);
    ensure(file.sha === expected, 'STALE_FILE', '元のファイルが変わりました。もう一度開いて差分を確認してください。', 409);
    ensure(file.text !== text, 'NO_CHANGES', '変更がありません。');
    return { id: randomUUID(), path, before: file.text, after: text, status: 'pending', at: Date.now() };
  }
  function apply(change, undo = false) {
    // Approval is bound to server-held bytes, never to a second client payload.
    const { path } = change;
    const before = undo ? change.after : change.before;
    const after = undo ? change.before : change.after;
    const expected = before === null ? null : digest(before);
    ensure(after !== null, 'NEW_FILE', '新規作成したファイルは手元で確認してから削除してください。');
    draft(path, after, expected);
    const full = locate(path, { create: before === null });
    if (before === null) mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    ensure(realpathSync(dirname(full)) === dirname(full), 'UNSAFE_PATH');
    const stage = join(dirname(full), '.ade-' + randomUUID() + '.tmp');
    let written = false;
    try {
      writeFileSync(stage, after, { flag: 'wx', mode: 0o600 });
      written = true;
      const actual = read(path, true);
      ensure(actual.text === before, 'STALE_FILE', '元のファイルが変わりました。再確認してください。', 409);
      if (before === null) {
        linkSync(stage, full); // atomic create-if-absent
      } else {
        chmodSync(stage, lstatSync(full).mode & 0o777);
        renameSync(stage, full);
        written = false;
      }
    } finally { if (written) unlinkSync(stage); }
    return digest(after);
  }
  function status() {
    try {
      const top = git(root, ['rev-parse', '--show-toplevel']).toString().trimEnd();
      if (realpathSync(top) !== root) return null;
      const raw = git(root, ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all',
        '--no-renames', '--ignore-submodules=all']).toString().split('\0');
      const branch = raw.shift().slice(3).split('...')[0].replace(/^No commits yet on /, '');
      const files = [];
      for (const row of raw) {
        const path = row.slice(3);
        if (!validPath(path)) continue;
        try { locate(path, { create: true }); } catch { continue; }
        const rawCode = row.slice(0, 2);
        const staged = rawCode[0] !== ' ' && rawCode[0] !== '?';
        const unstaged = rawCode[1] !== ' ' || rawCode[0] === '?';
        files.push({ code: rawCode.trim(), path, staged, unstaged });
        if (files.length > 150) break;
      }
      let head = null;
      try { head = git(root, ['rev-parse', '--verify', 'HEAD']).toString().trim(); } catch { /* unborn */ }
      return { branch: allowedText(branch) ? branch : 'Git', head, files: files.slice(0, 150), truncated: files.length > 150 };
    } catch { return null; }
  }
  function gitDiff(path) {
    const repo = status();
    const entry = repo?.files.find(item => item.path === path);
    ensure(entry, 'NOT_CHANGED', '差分が変わりました。Git の一覧を更新してください。');
    const file = read(path, true);
    let original = null;
    if (repo.head && !['A', '?'].includes(entry.code[0])) {
      try { original = checkedText(git(root, ['cat-file', 'blob', repo.head + ':' + path], maxFileSize)); }
      catch { throw fileError(); }
    }
    return { path, parts: changes(original, file.text), head: repo.head };
  }
  function hasConflictMarkers(text) {
    if (typeof text !== 'string') return false;
    return /^<{7,}(?: |\r?$)/m.test(text) && /^>{7,}(?: |\r?$)/m.test(text);
  }
  function stage(path) {
    ensure(validPath(path), 'BAD_PATH', '有効なパスを指定してください。');
    try { locate(path, { create: true }); } catch { throw fileError(); }
    try {
      git(root, ['add', '--', path]);
      return status();
    } catch {
      throw new AdeError('STAGE_FAILED', 'ファイルをステージできませんでした: ' + path);
    }
  }
  function unstage(path) {
    ensure(validPath(path), 'BAD_PATH', '有効なパスを指定してください。');
    try { locate(path, { create: true }); } catch { throw fileError(); }
    const repo = status();
    try {
      if (repo?.head) git(root, ['reset', 'HEAD', '--', path]);
      else git(root, ['rm', '--cached', '--quiet', '--', path]);
      return status();
    } catch {
      throw new AdeError('UNSTAGE_FAILED', 'ファイルのステージを解除できませんでした: ' + path);
    }
  }
  function stageAll() {
    const repo = status();
    ensure(repo, 'NEED_GIT', 'Git リポジトリで利用できます。');
    const paths = [];
    for (let i = 0; i < repo.files.length; i++) {
      const f = repo.files[i];
      if (f.unstaged) paths.push(f.path);
    }
    if (!paths.length) return repo;
    try {
      git(root, ['add', '--', ...paths]);
      return status();
    } catch {
      throw new AdeError('STAGE_FAILED', 'ファイルを一括ステージできませんでした。');
    }
  }
  function unstageAll() {
    const repo = status();
    ensure(repo, 'NEED_GIT', 'Git リポジトリで利用できます。');
    const paths = [];
    for (let i = 0; i < repo.files.length; i++) {
      const f = repo.files[i];
      if (f.staged) paths.push(f.path);
    }
    if (!paths.length) return repo;
    try {
      if (repo.head) git(root, ['reset', 'HEAD', '--', ...paths]);
      else git(root, ['rm', '--cached', '--quiet', '--', ...paths]);
      return status();
    } catch {
      throw new AdeError('UNSTAGE_FAILED', 'ステージを一括解除できませんでした。');
    }
  }
  function discard(path) {
    ensure(validPath(path), 'BAD_PATH', '有効なパスを指定してください。');
    try { locate(path, { create: true }); } catch { throw fileError(); }
    const repo = status();
    const entry = repo?.files.find(f => f.path === path);
    ensure(entry, 'NOT_CHANGED', '対象ファイルに変更がありません。', 409);
    ensure(!entry.code.includes('?'), 'UNTRACKED_FILE', '未追跡ファイルは安全のためここから破棄できません。', 409);
    try {
      git(root, ['checkout', '--', path]);
      return status();
    } catch {
      throw new AdeError('DISCARD_FAILED', '変更を破棄できませんでした: ' + path);
    }
  }
  function commit(commitMessage, paths, { stagedOnly = false } = {}) {
    const msg = typeof commitMessage === 'string' ? commitMessage.trim() : '';
    ensure(msg && msg.length <= 200 && !/[\r\n\0]/.test(msg) && allowedText(msg),
      'BAD_COMMIT_MESSAGE', '1行の安全なコミットメッセージを入力してください。');
    const repo = status();
    ensure(repo && repo.files.length > 0, 'NO_CHANGES', 'コミット対象の変更がありません。');
    const selected = [];
    if (stagedOnly) {
      for (let i = 0; i < repo.files.length; i++) if (repo.files[i].staged) selected.push(repo.files[i].path);
    } else if (Array.isArray(paths) && paths.length) {
      const validPaths = new Set();
      for (let i = 0; i < repo.files.length; i++) validPaths.add(repo.files[i].path);
      for (let i = 0; i < paths.length; i++) if (validPaths.has(paths[i])) selected.push(paths[i]);
    } else {
      for (let i = 0; i < repo.files.length; i++) selected.push(repo.files[i].path);
    }
    ensure(selected.length > 0, 'NO_CHANGES', stagedOnly ? 'ステージ済みのファイルがありません。' : '有効なコミット対象ファイルがありません。');
    // Refuse commits with unresolved conflict markers even when .gitattributes sets `-diff` (t3code #60591).
    for (const filePath of selected) {
      let content = null;
      try { content = read(filePath, true).text; } catch { /* binary/protected skipped here */ }
      if (hasConflictMarkers(content)) {
        throw new AdeError('CONFLICT_MARKERS',
          '未解決のコンフリクトマーカーが残っているためコミットを中止しました: ' + filePath, 409);
      }
    }
    try {
      if (!stagedOnly) git(root, ['add', '--', ...selected]);
      git(root, ['commit', '--no-verify', '-m', msg]);
      const sha = git(root, ['rev-parse', '--short', 'HEAD']).toString().trim();
      return { sha, count: selected.length, branch: repo.branch, message: msg };
    } catch {
      throw new AdeError('COMMIT_FAILED', 'コミットを作成できませんでした。Git のユーザー設定（user.name / user.email）と状態を確認してください。');
    }
  }
  return { root, read, list, browse, draft, apply, status, gitDiff, stage, unstage, stageAll, unstageAll, discard, commit };
}

export function isCheckout(root, path, branch) {
  try {
    const common = base => realpathSync(resolve(base, git(base, ['rev-parse', '--git-common-dir']).toString().trimEnd()));
    return realpathSync(path) === path && realpathSync(git(path, ['rev-parse', '--show-toplevel']).toString().trimEnd()) === path
      && git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']).toString().trimEnd() === branch && common(root) === common(path);
  } catch { return false; }
}

export function checkout(root, store, id, head, branch) {
  ensure(/^[0-9a-f-]{36}$/.test(id) && /^[a-f0-9]{40,64}$/.test(head) && branch === 'ade/' + id.slice(0, 12),
    'NEED_GIT', 'コミットのある Git プロジェクトを選んでください。');
  const dir = join(store, 'trees');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  ensure(realpathSync(dir) === dir && !dir.startsWith(root + sep), 'UNSAFE_WORKTREE', '作業領域の外にある保存先を使ってください。');
  const path = join(dir, id);
  try {
    git(root, ['worktree', 'add', '--quiet', '-b', branch, path, head]);
    ensure(isCheckout(root, path, branch));
  } catch { throw new AdeError('WORKTREE_FAILED', '作業ツリーを作成できません。Git の状態と書き込み権限を確認してください。'); }
}

function listNestedWorktrees(root, targetPath) {
  try {
    const canonical = realpathSync(targetPath);
    const prefix = canonical.endsWith(sep) ? canonical : canonical + sep;
    const raw = git(root, ['worktree', 'list', '--porcelain', '-z']).toString().split('\0');
    const nested = new Set();
    for (const row of raw) {
      if (!row.startsWith('worktree ')) continue;
      const entry = row.slice(9);
      let real;
      try { real = realpathSync(entry); } catch { real = resolve(entry); }
      if (real !== canonical && real.startsWith(prefix)) {
        nested.add(relative(canonical, real).split(sep).join('/') || entry);
      }
    }
    // Git lists only its own worktrees. A separate repo, including a linked
    // checkout under an ignored folder, is also at risk from --force.
    const pending = [canonical];
    while (pending.length) {
      const dir = pending.pop();
      if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw new Error('checkout changed');
      const entries = readdirSync(dir, { withFileTypes: true });
      if (dir !== canonical && entries.some(e => e.name.toLowerCase() === '.git')) {
        nested.add(relative(canonical, dir).split(sep).join('/'));
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.toLowerCase() !== '.git') pending.push(join(dir, entry.name));
      }
    }
    return [...nested].sort();
  } catch {
    throw new AdeError('WORKTREE_REMOVE_FAILED', '内部の Git 作業ツリーやリポジトリを確認できませんでした。');
  }
}

// A detached HEAD during a rebase is a live checkout, not a missing directory.
// Recheck the branch at removal too, before either dropping the thread link or deleting a ref.
function removableCheckout(root, path, branch) {
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return false;
    if (isCheckout(root, path, branch)) {
      const admin = git(path, ['rev-parse', '--absolute-git-dir']).toString().trimEnd();
      if (isAbsolute(admin) && ['rebase-apply', 'rebase-merge'].every(name =>
        !lstatSync(join(admin, name), { throwIfNoEntry: false }))) return true;
    }
  } catch { /* unreadable worktrees must stay linked */ }
  throw new AdeError('WORKTREE_CHANGED',
    '作業ツリーのブランチを確認できないか、リベース中です。Git の状態を確認してから再試行してください。', 409);
}

export function inspectWorktree(root, store, id, branch) {
  ensure(/^[0-9a-f-]{36}$/.test(id) && branch === 'ade/' + id.slice(0, 12), 'WORKTREE_MISSING', '対象の作業ツリーが見つかりません。');
  const path = join(store, 'trees', id);
  if (!removableCheckout(root, path, branch)) {
    return { exists: false, branch, dirty: [], ignored: [], dirtyTotal: 0, ignoredTotal: 0, nestedWorktrees: [] };
  }
  const nestedWorktrees = listNestedWorktrees(root, path);
  const raw = git(path, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--no-renames', '--ignore-submodules=all'])
    .toString().split('\0').filter(Boolean);
  const dirty = [], ignored = [];
  let dirtyTotal = 0, ignoredTotal = 0;
  for (const row of raw) {
    const code = row.slice(0, 2);
    const file = row.slice(3);
    if (code === '!!') {
      ignoredTotal++;
      if (ignored.length < 15) ignored.push(file);
    } else {
      dirtyTotal++;
      if (dirty.length < 15) dirty.push({ code: code.trim(), path: file });
    }
  }
  return { exists: true, branch, path, dirty, ignored, dirtyTotal, ignoredTotal, nestedWorktrees };
}

export function removeWorktree(root, store, id, branch, deleteBranch = false) {
  ensure(/^[0-9a-f-]{36}$/.test(id) && branch === 'ade/' + id.slice(0, 12), 'WORKTREE_MISSING', '対象の作業ツリーが見つかりません。');
  const dir = join(store, 'trees');
  const path = join(dir, id);
  ensure(!dir.startsWith(root + sep), 'UNSAFE_WORKTREE', '作業領域の外にある保存先を使ってください。');
  if (removableCheckout(root, path, branch)) {
    // Recheck the tree right before deletion so a nested checkout
    // created since inspection cannot be deleted with the parent (orca #72697).
    const nested = listNestedWorktrees(root, path);
    ensure(nested.length === 0, 'NESTED_WORKTREE',
      '内部に別の Git 作業ツリーまたはリポジトリがあるため削除を中止しました。 ' + nested.slice(0, 3).join(', '), 409);
    try {
      git(root, ['worktree', 'remove', '--force', path]);
    } catch {
      throw new AdeError('WORKTREE_REMOVE_FAILED', '作業ツリーを削除できませんでした。開いているファイルや権限を確認してください。');
    }
  }
  if (deleteBranch) {
    try { git(root, ['branch', '-D', branch]); } catch { /* branch may already be removed or checked out */ }
  }
}
