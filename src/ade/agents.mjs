import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

const catalog = [
  { id: 'codex', name: 'Codex CLI', bin: 'codex', role: '実装・テスト・PR 作成' },
  { id: 'claude', name: 'Claude Code', bin: 'claude', role: '設計・実装・リファクタリング' },
  { id: 'opencode', name: 'OpenCode', bin: 'opencode', role: 'ローカル / ACP コーディング' },
  { id: 'orca', name: 'Orca CLI', bin: 'orca', role: 'Worktree / 並列エージェント管理' }
];

function findExecutable(bin, env) {
  const raw = env?.PATH;
  if (!raw) return null;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of raw.split(delimiter)) {
    // Reject empty/relative PATH segments (hermes-agent #174259) so cwd cannot spoof CLIs.
    if (!dir || !isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = join(dir, bin + ext);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* next */ }
    }
  }
  return null;
}

export function detectExternalAgents({ env = process.env, offline = false, demo = false } = {}) {
  if (offline || demo) return [];
  return catalog
    .map(item => ({ ...item, available: !!findExecutable(item.bin, env) }))
    .filter(item => item.available)
    .map(({ id, name, bin, role }) => ({ id, name, bin, role }));
}

export function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

export function handoffCommand(agentId, cwd, brief = '') {
  const dir = shellQuote(cwd);
  const note = brief ? ' ' + shellQuote(brief.slice(0, 400)) : '';
  switch (agentId) {
    case 'codex': return `cd ${dir} && codex${note}`;
    case 'claude': return `cd ${dir} && claude${note}`;
    case 'opencode': return `cd ${dir} && opencode`;
    case 'orca': return `cd ${dir} && orca`;
    default: return `cd ${dir}`;
  }
}
