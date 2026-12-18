import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const privateName = /^(?:\.(?!github$|gitignore$|editorconfig$)|node_modules$|auth\.json$|credentials\.json$|artifacts$|data$|temp$)|\.(?:pem|key|p12|pfx|mp4|mov|zip|tgz|sqlite|db)$/i;
export const credential = /sk-or-v1-[A-Za-z0-9_-]{20,}|-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|"type"\s*:\s*"service_account"/;
export const maxFileSize = 256 * 1024;

export function workspacePolicy(directory, envFile, privateDirectories = []) {
  const root = realpathSync(directory);
  const secret = envFile && resolve(envFile);
  const real = path => {
    try { return realpathSync(path); } catch { return resolve(path); }
  };
  // Filenames may have case or Unicode aliases on a local volume. Protect all
  // spellings of a configured key, even before the file has been created.
  const normalized = path => path.normalize('NFC').toLowerCase();
  const privatePaths = new Set([...privateDirectories, secret].filter(Boolean)
    .flatMap(path => [normalized(resolve(path)), normalized(real(path))]));
  const restricted = path => privatePaths.has(normalized(path));

  function check(path, { directoryOnly = false, create = false, metadataOnly = false } = {}) {
    const full = resolve(root, path);
    const rel = relative(root, full);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || restricted(root)) {
      throw new Error('Path is outside the coding workspace.');
    }
    if (!rel && !directoryOnly) throw new Error('A workspace file is required.');
    let cursor = root;
    const parts = rel ? rel.split(sep) : [];
    for (const [index, part] of parts.entries()) {
      if (privateName.test(part)) throw new Error('Path is protected.');
      cursor = join(cursor, part);
      if (restricted(cursor)) throw new Error('Path is protected.');
      const info = lstatSync(cursor, { throwIfNoEntry: false });
      if (!info && create) continue;
      if (!info || info.isSymbolicLink()) throw new Error('File is unavailable or is a symbolic link.');
      const leaf = index === parts.length - 1;
      if (!leaf || directoryOnly) {
        if (!info.isDirectory()) throw new Error('A workspace directory is required.');
      } else {
        if (!info.isFile() || info.nlink !== 1 || info.size > maxFileSize) throw new Error('File is outside the allowed type or size.');
        if (metadataOnly) continue;
        const data = readFileSync(cursor);
        if (data.includes(0) || credential.test(data.toString('utf8'))) throw new Error('File is binary or contains protected credentials.');
      }
    }
    return full;
  }

  function list(path, limit = 200) {
    const directory = check(path ?? '.', { directoryOnly: true });
    return readdirSync(directory, { withFileTypes: true })
      .filter(entry => (entry.isDirectory() || entry.isFile()) && !privateName.test(entry.name)
        && !restricted(join(directory, entry.name)))
      .map(entry => entry.name + (entry.isDirectory() ? '/' : '')).sort().slice(0, limit);
  }

  return { root, check, list };
}
