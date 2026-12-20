import { parseArgs } from 'node:util';
import { realpathSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { profileDirectory, selectEnvFile } from '../profile.mjs';
import { createDemo } from './demo.mjs';
import { AdeError, ensure } from './errors.mjs';

const usage = [
  'tactixcore-code ade [--workspace DIR] [--playground DIR] [--match FILE]',
  '                    [--studio dev|off] [--vertex-project ID] [--vertex-location LOC]',
  '                    [--key-file PATH | --offline] [--allow-tests] [--no-open] [--port PORT]',
  'tactixcore-code ade --demo [--no-open] [--port PORT]',
  '',
  'Open a local agent workspace for a trusted directory. The default port is random.',
  '--match loads a project-relative tactixcore-shots/v1 JSON file.',
  'The default view is Strategy Navigator dev (read-only), or the pitch with --match.',
  '--studio dev opens the team browser even with --match. --studio off disables Studio.',
  '--offline disables provider calls, Studio and analysis engines.',
  '--vertex-project / --vertex-location configure Vertex AI ADC models without OpenRouter keys.',
  '--allow-tests lets you confirm node --test, terminal commands and background processes for trusted projects. Commands run with your OS permissions.',
  '--demo uses a temporary workspace with synthetic shots; closing the host discards it.'
].join('\n');

export function parseAde(args) {
  const flag = { type: 'boolean' }, value = { type: 'string' };
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    help: flag, demo: flag, offline: flag, 'allow-tests': flag, 'no-open': flag, 'key-file': value,
    workspace: value, playground: value, port: value, match: value, studio: value,
    'vertex-project': value, 'vertex-location': value
  } });
  ensure(tokens.length === Object.keys(values).length);
  ensure(!values.demo || !['workspace', 'playground', 'key-file', 'match', 'vertex-project', 'vertex-location'].some(name => name in values));
  ensure(!values.offline || !['key-file', 'vertex-project', 'vertex-location'].some(name => name in values));
  ensure([undefined, 'dev', 'off'].includes(values.studio));
  ensure(values.studio !== 'dev' || !(values.demo || values.offline));
  ensure(!values['allow-tests'] || !(values.offline || values.demo));
  ensure(Object.values(values).every(v => typeof v !== 'string' || !!v.trim()));
  ensure(values.port === undefined || /^(?:0|[1-9]\d{0,4})$/.test(values.port) && Number(values.port) <= 65535);
  return values;
}

function launchBrowser(url) {
  const [command, ...args] = process.platform === 'darwin' ? ['/usr/bin/open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
  const proc = spawn(command, args, { shell: false, stdio: 'ignore', windowsHide: true });
  proc.on('error', () => {}); // The URL is also available in the terminal.
  proc.unref();
}

export async function runAde(args, { env, out, err, readKey }) {
  let values;
  try { values = parseAde(args); } catch { err(usage); return 2; }
  if (values.help) { out(usage); return 0; }
  let temporary, instance;
  try {
    const { startAde } = await import('./server.mjs');
    const offline = !!(values.offline || values.demo);
    if (values.demo) temporary = realpathSync(mkdtempSync(join(tmpdir(), 'tactixcore-ade-')));
    const { root, demoEdit } = temporary ? createDemo(temporary) : { root: realpathSync(values.workspace ?? process.cwd()) };
    const playground = temporary ? root : realpathSync(values.playground ?? env.TACTIXCORE_PLAYGROUND ?? root);
    ensure(statSync(root).isDirectory() && statSync(playground).isDirectory());
    const profile = temporary ? join(temporary, 'profile') : profileDirectory(env);
    let key, envFile;
    if (!offline) {
      envFile = selectEnvFile(values['key-file'], env);
      if (envFile !== undefined || env.OPENROUTER_API_KEY) {
        try { key = readKey(envFile, env); }
        catch {
          if (values['key-file']) throw new AdeError('BAD_KEY', '指定したキー設定を読み取れません。');
          err('OpenRouter の設定を確認できません。Pi への接続を無効にします。');
        }
      }
    }
    instance = await startAde({ root, playground, profile, key, envFile, demo: !!temporary, demoEdit, offline,
      env, port: Number(values.port ?? 0), matchPath: values.match, allowTests: values['allow-tests'],
      studio: values.studio, vertexProject: values['vertex-project'], vertexLocation: values['vertex-location'],
      openStudioBrowser: launchBrowser });
    out('TactixCore Code ADE  ' + instance.url);
    out('この起動用リンクは共有しないでください。終了は Ctrl+C。' +
      (temporary ? ' デモの変更は終了時に破棄されます。' : ''));
    if (!values['no-open']) launchBrowser(instance.url);
    await new Promise(resolve => {
      function stop() {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        resolve();
      }
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  } catch (error) {
    err(error instanceof AdeError ? error.message : error.code === 'EADDRINUSE'
      ? 'このポートは使用中です。--port 0 を指定してください。' : 'ADE を起動できません。保存先と作業領域を確認してください。');
    return 1;
  } finally {
    await instance?.close();
    if (temporary) rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}
