import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '../analysis-plan.mjs';
import { AdeError, ensure, line } from './errors.mjs';

export function message(role, text, meta = {}) {
  return { id: randomUUID(), at: Date.now(), role, text, ...meta };
}

export function newThread(title = '新しいスレッド') {
  return { id: randomUUID(), title: line(title), created: Date.now(), updated: Date.now(), revision: 0,
    pinned: false, archived: false, mode: 'ask', model: 'local', branch: null, messages: [], changes: [] };
}

export function openStore(profile, root, playground) {
  const schema = 1;
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  let dir = realpathSync(profile);
  for (const segment of ['ade', digest(JSON.stringify([root, playground]))]) {
    dir = join(dir, segment);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    ensure(realpathSync(dir) === dir && lstatSync(dir).isDirectory(), 'PROFILE', '保存先を確認してください。');
    chmodSync(dir, 0o700);
  }
  const file = join(dir, 'threads.sqlite');
  const existing = lstatSync(file, { throwIfNoEntry: false });
  ensure(!existing || existing.isFile() && existing.nlink === 1, 'PROFILE', '保存先が不正です。');

  const db = new DatabaseSync(file);
  try {
    // Keep a single writer for this workspace. A second ADE must not mark
    // the first one's active turns as interrupted.
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    chmodSync(file, 0o600);
    const version = db.prepare('PRAGMA user_version').get().user_version;
    ensure(version === 0 || version === schema, 'SCHEMA', '保存データに対応する新しい Code を使ってください。');
    db.exec('CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, revision INTEGER, updated INTEGER, data TEXT); PRAGMA user_version=1;');
    const select = db.prepare('SELECT data FROM threads WHERE id=?');
    let cache;
    const write = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, updated=excluded.updated, data=excluded.data WHERE threads.revision=excluded.revision-1');
    function read(id) {
      const row = typeof id === 'string' && select.get(id);
      ensure(row, 'NOT_FOUND', 'スレッドが見つかりません。', 404);
      return JSON.parse(row.data);
    }
    function save(thread, beforeCommit) {
      const saved = { ...thread, updated: Date.now(), revision: thread.revision + 1 };
      const text = JSON.stringify(saved);
      ensure(Buffer.byteLength(text) <= 8 * 1024 * 1024, 'THREAD_FULL', 'このスレッドの容量が上限に達しました。新しいスレッドを作ってください。', 409);
      // Reject stale or oversized records before touching a workspace file.
      // A failed file operation must leave the proposal pending.
      db.exec('BEGIN IMMEDIATE');
      try {
        ensure(write.run(saved.id, saved.revision, saved.updated, text).changes === 1,
          'STALE_THREAD', '他の画面で更新されました。内容を再確認してください。', 409);
        beforeCommit?.();
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* SQLite may have already rolled back */ }
        throw error;
      }
      Object.assign(thread, saved);
      cache = undefined;
      return thread;
    }
    const summaries = db.prepare(`SELECT id,revision,updated,json_extract(data,'$.title') title,
      json_extract(data,'$.branch') branch,json_extract(data,'$.pinned') pinned,
      json_extract(data,'$.archived') archived,json_extract(data,'$.running') running,
      json_extract(data,'$.source') source,json_extract(data,'$.sourceTitle') sourceTitle,
      json_extract(data,'$.repo') repo,
      json_extract(data,'$.studio.team') studioTeam, json_extract(data,'$.studio.games[0]') studioGame,
      json_extract(data,'$.model') model,json_extract(data,'$.matchKey') matchKey,json_extract(data,'$.pending') pending
      FROM threads ORDER BY pinned DESC, updated DESC,rowid DESC`);
    function list() {
      // This store is the exclusive writer. While Pi streams tokens, there
      // is no need to parse every stored conversation for each notification.
      return cache ??= Object.freeze(summaries.all().map(t => Object.freeze({ ...t, pinned: !!t.pinned,
        archived: !!t.archived, running: !!t.running })));
    }
    for (const item of list().filter(t => t.running)) {
      const t = read(item.id);
      delete t.running;
      t.messages.push(message('system', '前回の実行中に接続が終了しました。未完了の操作は自動で再送していません。', { failed: true }));
      save(t);
    }
    return { dir, read, save, list, close: () => db.close() };
  } catch (error) {
    db.close();
    if (error?.errcode === 5) throw new AdeError('IN_USE', 'この作業領域の ADE は起動済みです。');
    throw error;
  }
}
