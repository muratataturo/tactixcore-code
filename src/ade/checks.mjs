import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { digest } from '../analysis-plan.mjs';
import { matchData } from './match.mjs';
import { loadSportProfileRegistry } from '../sport-profiles.mjs';
import { allowedText } from './workspace.mjs';
import { safeGitEnv, safePathEnv, sliceUtf8Tail, flattenRetainedSlice } from './text.mjs';
import { ensure, AdeError } from './errors.mjs';

const maxLog = 48000;
function clean(text, root) {
  const value = stripVTControlCharacters(text).replaceAll(root, '.')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '');
  return allowedText(value) ? value : '保護対象の文字列が含まれるため、出力を非表示にしました。';
}

// This is not a general terminal. The user may opt into the fixed test
// command for a trusted repository. Syntax checks only parse stdin.
async function nodeProcess(args, { root, input, signal, onText, timeout }) {
  signal.throwIfAborted();
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'ade-check-')));
  const env = {
    HOME: temp, USERPROFILE: temp, TMPDIR: temp, TEMP: temp, TMP: temp, LANG: 'C', NO_COLOR: '1',
    PATH: safePathEnv([dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter)),
    SystemRoot: process.env.SystemRoot, ...safeGitEnv
  };
  const grouped = process.platform !== 'win32';
  try {
    return await new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, args, { env, shell: false, windowsHide: true, detached: grouped,
        cwd: input === undefined ? root : temp, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '', truncated = false, timedOut = false, settled = false, update, last = 0;
      const stop = () => {
        if (!proc.pid) return;
        try {
          if (grouped) process.kill(-proc.pid, 'SIGKILL');
          else proc.kill('SIGKILL');
        } catch { /* already exited */ }
      };
      const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      };
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      const append = chunk => {
        output += chunk;
        if (output.length > maxLog) {
          output = flattenRetainedSlice(sliceUtf8Tail(output, maxLog));
          truncated = true;
        }
        if (onText && Date.now() - last > 120) {
          last = Date.now();
          const tail = output.slice(0, output.lastIndexOf('\n') + 1);
          if (tail && tail !== update) { update = tail; onText(clean(tail, root).slice(-2500)); }
        }
      };
      for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding('utf8').on('data', append);
      proc.stdin.on('error', () => {}); // a cancelled command can close stdin early
      proc.on('error', () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new AdeError('CHECK_START', 'Node.js を起動できません。'));
      });
      proc.once('close', code => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ code, passed: code === 0 && !timedOut, output:
          (timedOut ? '制限時間を超えたため停止しました。\n' : '') + (truncated ? '…先頭の出力を省略…\n' : '') + clean(output, root).trim() });
      });
      proc.stdin.end(input);
    });
  } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 2 }); }
}

function result(label, check) {
  return { via: 'local', kind: 'check', failed: !check.passed, check, text: label + (check.passed ? ' に合格しました。' : ' に失敗しました。') };
}

export async function checkFile({ path, text }, { signal, progress, root }) {
  const sha = digest(text);
  const js = /\.(?:c|m)?js$/i.test(path);
  ensure(js || /\.json$/i.test(path), 'CHECK_TYPE', '構文チェックは JavaScript と JSON で使えます。');
  progress('構文チェック', path);
  let resultData;
  if (js) {
    const type = /\.cjs$/i.test(path) ? 'commonjs' : 'module';
    resultData = await nodeProcess(['--check', '--input-type=' + type, '-'], { root, signal, input: text, timeout: 10000 });
  } else {
    try {
      const data = JSON.parse(text);
      if (data?.schema === 'tactixcore-shots/v1') matchData(data, { registry: loadSportProfileRegistry({ playgroundRoot: root }) });
      resultData = { passed: true, code: 0, output: '' };
    } catch (error) {
      resultData = { passed: false, code: 1, output: error instanceof SyntaxError ? clean(error.message, root)
        : 'シュート記録の形式を確認してください。' };
    }
  }
  return result('構文チェック', { kind: 'syntax', path, sha, ...resultData });
}

export async function checkProject(root, { signal, progress, onText }) {
  progress('テストを実行', 'node --test');
  const run = await nodeProcess(['--test'], { root, signal, onText, timeout: 120000 });
  return result('テスト', { kind: 'tests', command: 'node --test', ...run });
}
