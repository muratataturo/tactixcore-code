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
    // Bound SQLite page cache to 8 MiB (matching Orca #63841) and wait briefly
    // for concurrent openers instead of throwing a spurious fatal lock error (hermes-agent #174343).
    db.exec('PRAGMA busy_timeout=5000; PRAGMA locking_mode=EXCLUSIVE; PRAGMA cache_size=-8192; PRAGMA temp_store=MEMORY; BEGIN EXCLUSIVE; COMMIT;');
    chmodSync(file, 0o600);
    const version = db.prepare('PRAGMA user_version').get().user_version;
    ensure(version === 0 || version === schema, 'SCHEMA', '保存データに対応する新しい Code を使ってください。');
    db.exec(`CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, revision INTEGER, updated INTEGER, data TEXT);
      CREATE INDEX IF NOT EXISTS idx_threads_updated ON threads(updated DESC);
      PRAGMA user_version=1;`);
    const select = db.prepare('SELECT data FROM threads WHERE id=?');
    const write = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, updated=excluded.updated, data=excluded.data WHERE threads.revision=excluded.revision-1');
    const summaries = db.prepare(`SELECT id,revision,updated,json_extract(data,'$.title') title,
      json_extract(data,'$.branch') branch,json_extract(data,'$.pinned') pinned,
      json_extract(data,'$.archived') archived,json_extract(data,'$.running') running,
      json_extract(data,'$.source') source,json_extract(data,'$.sourceTitle') sourceTitle,
      json_extract(data,'$.repo') repo,
      json_extract(data,'$.studio.team') studioTeam, json_extract(data,'$.studio.games[0]') studioGame,
      json_extract(data,'$.model') model,json_extract(data,'$.matchKey') matchKey,json_extract(data,'$.pending') pending
      FROM threads ORDER BY pinned DESC, updated DESC,rowid DESC`);

    // Maintain an incremental in-memory summary index so saving one thread
    // never re-parses json_extract() across every 8 MiB thread in SQLite.
    // Track insertion/update order separately so same-millisecond updates keep
    // SQLite's `ORDER BY pinned DESC, updated DESC, rowid DESC` tie-breaker.
    const summaryById = new Map();
    const orderById = new Map();
    let nextOrder = 0;
    let cache;
    const toSummary = row => Object.freeze({
      id: row.id,
      revision: row.revision,
      updated: row.updated,
      title: row.title,
      branch: row.branch ?? null,
      pinned: !!row.pinned,
      archived: !!row.archived,
      running: !!row.running,
      source: row.source ?? null,
      sourceTitle: row.sourceTitle ?? null,
      repo: row.repo ?? null,
      studioTeam: row.studioTeam ?? null,
      studioGame: row.studioGame ?? null,
      model: row.model ?? null,
      matchKey: row.matchKey ?? null,
      pending: row.pending ?? 0
    });
    const initialRows = summaries.all();
    for (let i = initialRows.length - 1; i >= 0; i--) {
      const row = initialRows[i];
      summaryById.set(row.id, toSummary(row));
      orderById.set(row.id, ++nextOrder);
    }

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
        // Quiet top-level rollback so a failed SQLite error (e.g. disk full)
        // keeps its original cause instead of being masked (t3code #60085).
        try {
          if (db.isTransaction !== false) db.exec('ROLLBACK');
        } catch (rbErr) {
          if (!/no transaction is active/i.test(String(rbErr?.message ?? ''))) {
            // Preserve the original failure rather than throwing a secondary defect.
          }
        }
        throw error;
      }
      Object.assign(thread, saved);
      summaryById.set(saved.id, toSummary({
        ...saved,
        studioTeam: saved.studio?.team,
        studioGame: saved.studio?.games?.[0]
      }));
      if (!orderById.has(saved.id)) orderById.set(saved.id, ++nextOrder);
      cache = undefined;
      return thread;
    }
    function list() {
      // Sorted matching `ORDER BY pinned DESC, updated DESC, rowid DESC`.
      return cache ??= Object.freeze(
        [...summaryById.values()].sort((a, b) =>
          Number(b.pinned) - Number(a.pinned)
          || b.updated - a.updated
          || (orderById.get(b.id) ?? 0) - (orderById.get(a.id) ?? 0))
      );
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
    const msg = String(error?.message ?? '');
    if (error?.errcode === 5 || error?.errcode === 6 || /SQLITE_(?:BUSY|LOCKED)|database is locked/i.test(msg)) {
      throw new AdeError('IN_USE', 'この作業領域の ADE は既に起動中です。既存のウィンドウを使うか終了してから開き直してください。');
    }
    throw error;
  }
}
