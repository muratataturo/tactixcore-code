import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensure } from './errors.mjs';
import { allowedText } from './workspace.mjs';
import { safeGitEnv, safePathEnv, sliceUtf8Head, sliceUtf8Tail, flattenRetainedSlice } from './text.mjs';

const maxOutput = 128 * 1024;
const timeoutMs = 120_000;

export const commandPresets = [
  { id: 'test', label: 'node --test', cmd: 'node --test', desc: 'プロジェクトのユニットテストを実行' },
  { id: 'git-status', label: 'git status -sb', cmd: 'git status -sb', desc: '作業ツリーの差分状態を確認' },
  { id: 'git-log', label: 'git log -n 10', cmd: 'git log -n 10 --oneline', desc: '直近10件のコミット履歴を表示' },
  { id: 'check-public', label: 'npm run check:public', cmd: 'npm run check:public', desc: '公開ツリーの整合性を検査' }
];

function sanitizeOutput(text) {
  return allowedText(text) ? text : '[保護対象パターンを検出したため一部出力を伏せました]\n';
}

function terminateProcessTree(child, sig) {
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig);
    else child.kill(sig);
  } catch { /* already exited */ }
}

export async function runTerminalCommand(root, command, { signal, onText, progress }) {
  const trimmed = typeof command === 'string' ? command.trim() : '';
  ensure(trimmed && trimmed.length <= 1000 && !/[\r\n\0]/.test(trimmed) && allowedText(trimmed),
    'BAD_COMMAND', '単一行の安全なコマンドを入力してください。');
  progress('コマンドを実行', trimmed.slice(0, 80));
  const home = mkdtempSync(join(tmpdir(), 'tactixcore-ade-term-'));
  const shell = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', trimmed] : ['-lc', trimmed];
  let combined = '';
  let combinedBytes = 0;
  let timedOut = false;

  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(shell, args, {
        cwd: root,
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: safePathEnv(process.env.PATH),
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          LANG: process.env.LANG || 'C.UTF-8',
          TERM: 'dumb',
          CI: '1',
          ...safeGitEnv
        }
      });

      let lastPush = 0;
      let killTimer = null;
      let exited = false;
      const escalateKill = () => {
        terminateProcessTree(child, 'SIGTERM');
        if (!killTimer && !exited) {
          killTimer = setTimeout(() => {
            killTimer = null;
            if (!exited) terminateProcessTree(child, 'SIGKILL');
          }, 2000);
          killTimer.unref?.();
        }
      };

      const append = chunk => {
        if (combinedBytes >= maxOutput) return;
        const str = chunk.toString('utf8');
        const bytes = Buffer.byteLength(str, 'utf8');
        const hitLimit = combinedBytes + bytes > maxOutput;
        if (hitLimit) {
          combined = flattenRetainedSlice(sliceUtf8Head(combined + str, maxOutput)) + '\n…（出力上限 128 KiB で省略）';
          combinedBytes = maxOutput;
        } else {
          combined += str;
          combinedBytes += bytes;
        }
        const now = Date.now();
        if (onText && (hitLimit || now - lastPush > 120)) {
          lastPush = now;
          onText(sanitizeOutput(combined));
        }
      };

      child.stdout.on('data', append);
      child.stderr.on('data', append);

      const timer = setTimeout(() => {
        timedOut = true;
        escalateKill();
      }, timeoutMs);

      const onAbort = () => escalateKill();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();

      let settled = false;
      const cleanup = () => {
        exited = true;
        clearTimeout(timer);
        if (killTimer) { clearTimeout(killTimer); killTimer = null; }
        signal?.removeEventListener('abort', onAbort);
      };
      child.on('error', err => { if (settled) return; settled = true; cleanup(); reject(err); });
      child.on('close', exitCode => { if (settled) return; settled = true; cleanup(); resolve(exitCode ?? 1); });
    });

    signal?.throwIfAborted();
    const safeOut = sanitizeOutput(combined).trimEnd();
    const ok = code === 0 && !timedOut;
    const heading = timedOut
      ? 'コマンドが時間上限（120秒）に達しました: `' + trimmed + '`'
      : ok
        ? 'コマンドが正常終了しました: `' + trimmed + '`'
        : 'コマンドが終了値 ' + code + ' で終了しました: `' + trimmed + '`';
    return {
      via: 'local',
      model: '端末',
      text: heading,
      failed: !ok,
      check: { kind: 'terminal', command: trimmed, code, output: safeOut || '（出力なし）' }
    };
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function createProcessManager(onUpdate) {
  const procs = new Map();
  const EMPTY_PROCS = Object.freeze([]);
  const maxLog = 64 * 1024;
  const maxRetained = 24;

  function prune() {
    if (procs.size <= maxRetained) return;
    for (const [k, v] of procs) {
      if (procs.size <= maxRetained) break;
      if (v.status !== 'running') procs.delete(k);
    }
  }

  function start(threadId, root, command) {
    const trimmed = typeof command === 'string' ? command.trim() : '';
    ensure(trimmed && trimmed.length <= 1000 && !/[\r\n\0]/.test(trimmed) && allowedText(trimmed),
      'BAD_COMMAND', '単一行の安全なコマンドを入力してください。');
    let activeCount = 0;
    for (const p of procs.values()) if (p.status === 'running') activeCount++;
    ensure(activeCount < 2, 'BUSY', 'バックグラウンドプロセスは同時に2件まで起動できます。', 409);

    const id = randomUUID();
    const home = mkdtempSync(join(tmpdir(), 'tactixcore-ade-bg-'));
    const shell = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', trimmed] : ['-lc', trimmed];
    const child = spawn(shell, args, {
      cwd: root,
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: safePathEnv(process.env.PATH),
        SystemRoot: process.env.SystemRoot,
        HOME: home,
        USERPROFILE: home,
        LANG: process.env.LANG || 'C.UTF-8',
        TERM: 'dumb',
        CI: '1',
        ...safeGitEnv
      }
    });

    const entry = {
      id, threadId, command: trimmed, startedAt: Date.now(), status: 'running', exitCode: null,
      exited: false, output: '', child, home, killTimer: null
    };
    const append = chunk => {
      entry.output += chunk.toString('utf8');
      if (Buffer.byteLength(entry.output, 'utf8') > maxLog) {
        // Detach from the oversized backing string (orca #73843) and keep UTF-8 boundaries intact.
        entry.output = '…\n' + flattenRetainedSlice(sliceUtf8Tail(entry.output, maxLog));
      }
      onUpdate?.();
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const finish = code => {
      if (entry.exited) return;
      entry.exited = true;
      if (entry.killTimer) {
        clearTimeout(entry.killTimer);
        entry.killTimer = null;
      }
      if (entry.status === 'running') {
        entry.status = 'exited';
        entry.exitCode = code ?? 0;
        entry.endedAt = Date.now();
      }
      rmSync(home, { recursive: true, force: true, maxRetries: 3 });
      onUpdate?.();
    };
    child.on('error', () => finish(1));
    child.on('close', finish);
    procs.set(id, entry);
    prune();
    onUpdate?.();
    return view(entry);
  }

  function view(p) {
    return {
      id: p.id,
      threadId: p.threadId,
      command: p.command,
      startedAt: p.startedAt,
      endedAt: p.endedAt ?? null,
      status: p.status,
      exitCode: p.exitCode,
      output: sanitizeOutput(p.output)
    };
  }

  const FINISHED_TTL_MS = 60 * 60 * 1000;
  function list(threadId) {
    if (!procs.size) return EMPTY_PROCS;
    const cutoff = Date.now() - FINISHED_TTL_MS;
    const matched = [];
    for (const [id, p] of procs.entries()) {
      // Drop finished background jobs older than 1 hour on view/resume (hermes-agent #174062).
      if (p.exited && p.endedAt && p.endedAt < cutoff) {
        procs.delete(id);
        continue;
      }
      if (!threadId || p.threadId === threadId) matched.push(p);
    }
    if (!matched.length) return EMPTY_PROCS;
    return matched.slice(-6).reverse().map(view);
  }

  function clearFinished(threadId) {
    let removed = 0;
    for (const [id, p] of procs.entries()) {
      if (p.exited && (!threadId || p.threadId === threadId)) {
        procs.delete(id);
        removed++;
      }
    }
    if (removed) onUpdate?.();
    return removed;
  }

  function stop(id) {
    const entry = procs.get(id);
    ensure(entry, 'NOT_FOUND', 'プロセスが見つかりません。', 404);
    if (entry.status === 'running') {
      entry.status = 'stopped';
      entry.endedAt = Date.now();
      terminateProcessTree(entry.child, 'SIGTERM');
      if (!entry.exited) {
        entry.killTimer = setTimeout(() => {
          entry.killTimer = null;
          if (!entry.exited) terminateProcessTree(entry.child, 'SIGKILL');
          rmSync(entry.home, { recursive: true, force: true, maxRetries: 3 });
        }, 1500);
        entry.killTimer.unref?.();
      }
      onUpdate?.();
    }
    return view(entry);
  }

  function closeAll() {
    for (const entry of procs.values()) {
      if (entry.killTimer) {
        clearTimeout(entry.killTimer);
        entry.killTimer = null;
      }
      if (entry.status === 'running' && !entry.exited) {
        terminateProcessTree(entry.child, 'SIGTERM');
      }
      rmSync(entry.home, { recursive: true, force: true, maxRetries: 3 });
    }
    procs.clear();
  }

  return { start, list, stop, clearFinished, closeAll };
}
