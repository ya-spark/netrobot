import type { Json } from '@netrobot/contracts';
import { sql, type SqlBool } from 'kysely';

/** The text to search in: every text inside the value, in small letters. */
export function wordsIn(value: Json): string {
  const found: string[] = [];
  const collect = (item: Json) => {
    if (typeof item === 'string') found.push(item);
    else if (typeof item === 'number') found.push(String(item));
    else if (typeof item === 'object' && item !== null) Object.values(item).forEach(collect);
  };
  collect(value);
  return found.join('\n').toLowerCase();
}

/** True for a row whose `words` hold every word, anywhere and in any order. */
export function hasWords(text: string) {
  const found = text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`)
    .map((like) => sql`words like ${like} escape '\\'`);
  return sql<SqlBool>`(${sql.join(found, sql` and `)})`;
}
