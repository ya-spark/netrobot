import { closeSync, openSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Found } from './places.js';
import type { Read } from './reader.js';

const version = 1;

export interface Hit {
  place: string;
  path: string;
  part: string;
  /** Where that part starts. */
  from: number;
}

export interface Kept {
  text: string;
  cut: boolean;
  problem?: string;
}

/**
 * The words of every document, for searching. It can always be made again from the documents, so
 * it has a file of its own that is not part of a backup.
 */
export class IndexFile {
  private db: DatabaseSync | undefined;

  constructor(private readonly path: string) {}

  private get open(): DatabaseSync {
    if (this.db) return this.db;
    try {
      this.db = this.connect();
    } catch {
      for (const extra of ['', '-wal', '-shm']) rmSync(this.path + extra, { force: true });
      this.db = this.connect();
    }
    return this.db;
  }

  private connect(): DatabaseSync {
    closeSync(openSync(this.path, 'a', 0o600));
    const db = new DatabaseSync(this.path, { timeout: 5000 });
    try {
      db.exec('pragma journal_mode = wal; pragma synchronous = normal');
      const { user_version } = db.prepare('pragma user_version').get() as { user_version: number };
      if (user_version !== version) {
        db.exec(`
          drop table if exists docs;
          drop table if exists texts;
          create table docs (
            id integer primary key, place text not null, path text not null, size integer not null,
            modified real not null, cut integer not null, problem text, unique (place, path)
          );
          create virtual table texts using fts5(
            name, text, tokenize = 'porter unicode61 remove_diacritics 2'
          );
          pragma user_version = ${version};
        `);
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  all(place: string): (Found & { problem: string | null })[] {
    return this.open
      .prepare('select path, size, modified, problem from docs where place = ? order by path')
      .all(place) as unknown as (Found & { problem: string | null })[];
  }

  get(place: string, { path, size, modified }: Found): Kept | undefined {
    const row = this.open
      .prepare(
        `select texts.text, cut, problem from docs join texts on texts.rowid = docs.id
         where place = ? and path = ? and size = ? and modified = ?`,
      )
      .get(place, path, size, modified) as
      { text: string; cut: number; problem: string | null } | undefined;
    if (!row) return undefined;
    const { text, cut, problem } = row;
    return { text, cut: cut === 1, ...(problem !== null && { problem }) };
  }

  put(place: string, { path, size, modified }: Found, read: Read): void {
    const db = this.open;
    const problem = 'problem' in read ? read.problem : null;
    const { text, cut } = 'problem' in read ? { text: '', cut: false } : read;
    db.exec('begin immediate');
    try {
      this.remove(place, path);
      const { lastInsertRowid } = db
        .prepare(
          'insert into docs (place, path, size, modified, cut, problem) values (?,?,?,?,?,?)',
        )
        .run(place, path, size, modified, cut ? 1 : 0, problem);
      db.prepare('insert into texts (rowid, name, text) values (?, ?, ?)').run(
        lastInsertRowid,
        path,
        text,
      );
      db.exec('commit');
    } catch (error) {
      db.exec('rollback');
      throw error;
    }
  }

  remove(place: string, path: string): void {
    const db = this.open;
    const row = db.prepare('select id from docs where place = ? and path = ?').get(place, path);
    if (!row) return;
    db.prepare('delete from texts where rowid = ?').run(row['id'] as number);
    db.prepare('delete from docs where id = ?').run(row['id'] as number);
  }

  forget(place: string): void {
    for (const { path } of this.all(place)) this.remove(place, path);
  }

  /** Those with the most and the rarest of the words first. */
  search(places: { id: string; folder?: string }[], words: string, limit: number): Hit[] {
    const terms = words.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (terms.length === 0 || places.length === 0) return [];
    // Each one in quotes, so that none is taken for a command.
    const match = [...new Set(terms.slice(0, 30))]
      .map((term) => (term.length < 4 ? `"${term}"` : `"${term}"*`))
      .join(' OR ');
    const starts = places.map(({ id, folder }) => ({ id, start: folder ? `${folder}/` : '' }));
    const rows = this.open
      .prepare(
        `select place, path, texts.text, snippet(texts, 1, '', '', char(0), 60) as part
         from texts join docs on docs.id = texts.rowid
         where texts match ? and exists (
           select 1 from json_each(?) as one
           where json_extract(one.value, '$.id') = docs.place
             and substr(docs.path, 1, length(json_extract(one.value, '$.start')))
               = json_extract(one.value, '$.start')
         )
         order by bm25(texts, 4, 1) limit ?`,
      )
      .all(match, JSON.stringify(starts), limit) as unknown as (Hit & { text: string })[];
    return rows.map(({ place, path, text, part: marked }) => {
      const part = marked.replaceAll('\0', '');
      return { place, path, part: part.trim(), from: Math.max(0, text.indexOf(part)) };
    });
  }
}
