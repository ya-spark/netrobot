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

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A cron pattern as a person would say it. One that is not simple is given as it is. */
export function when(cron: string): string {
  const once = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(cron);
  if (once) return `Once, on ${once[1]} at ${once[2]}`;
  const [, minute, hour, day] = /^(\d+) (\d+|\*) \* \* (\*|1-5|[0-7])$/.exec(cron.trim()) ?? [];
  if (minute === undefined || hour === undefined || day === undefined) {
    return `By the pattern "${cron}"`;
  }
  const at = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
  const on =
    day === '*' ? 'Every day' : day === '1-5' ? 'Monday to Friday' : `Every ${days[+day % 7]}`;
  if (hour !== '*') return `${on} at ${at}`;
  return `${day === '*' ? 'Every hour' : `${on}, every hour`}, ${minute} minutes past`;
}

/** Any value as lines of plain text, with nothing left out. */
export function plain(value: Json): string {
  if (Array.isArray(value)) return value.map(plain).join(', ') || 'nothing';
  if (typeof value !== 'object' || value === null) return String(value);
  const lines = Object.entries(value).map(([name, item]) => `${name}: ${plain(item)}`);
  return lines.join('\n') || 'nothing';
}
