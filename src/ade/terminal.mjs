import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensure } from './errors.mjs';
import { allowedText } from './workspace.mjs';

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

export async function runTerminalCommand(root, command, { signal, onText, progress }) {
  const trimmed = typeof command === 'string' ? command.trim() : '';
  ensure(trimmed && trimmed.length <= 1000 && !/[\r\n\0]/.test(trimmed) && allowedText(trimmed),
    'BAD_COMMAND', '単一行の安全なコマンドを入力してください。');
  progress('コマンドを実行', trimmed.slice(0, 80));
  const home = mkdtempSync(join(tmpdir(), 'tactixcore-ade-term-'));
  const shell = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', trimmed] : ['-lc', trimmed];
  let combined = '';
  let truncated = false;
  let timedOut = false;

  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(shell, args, {
        cwd: root,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          LANG: process.env.LANG || 'C.UTF-8',
          TERM: 'dumb',
          CI: '1'
        }
      });

      const append = chunk => {
        const str = chunk.toString('utf8');
        if (Buffer.byteLength(combined) < maxOutput) {
          combined += str;
          if (Buffer.byteLength(combined) > maxOutput) {
            combined = combined.slice(0, maxOutput) + '\n…（出力上限 128 KiB で省略）';
            truncated = true;
          }
          onText?.(sanitizeOutput(combined));
        } else if (!truncated) {
          truncated = true;
        }
      };

      child.stdout.on('data', append);
      child.stderr.on('data', append);

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, timeoutMs);

      const onAbort = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', onAbort, { once: true });

      child.on('error', err => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      child.on('close', exitCode => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(exitCode ?? 1);
      });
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
