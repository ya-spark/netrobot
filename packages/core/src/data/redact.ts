import type { Json } from '@netrobot/contracts';

const shown = '[hidden]';

/** Shorter ones would also match ordinary words, and hide those everywhere. */
const shortest = 6;

/** Knows every password and key, so that none of them ends up in a log. */
export class Redactor {
  private readonly secrets = new Set<string>();
  private pattern: RegExp | undefined;

  hide(secret: string) {
    if (secret.length < shortest) return;
    // Also as it looks inside JSON, a web address or a sign-in header.
    const bytes = Buffer.from(secret);
    const forms = [
      secret,
      JSON.stringify(secret).slice(1, -1),
      encodeURIComponent(secret),
      bytes.toString('base64').replace(/=+$/, ''),
      bytes.toString('base64url'),
    ];
    forms.forEach((form) => this.secrets.add(form));
    // The longest first, so that no part of it is left over.
    const all = [...this.secrets].sort((a, b) => b.length - a.length);
    this.pattern = new RegExp(all.map((form) => RegExp.escape(form)).join('|'), 'g');
  }

  clean(text: string): string {
    return this.pattern ? text.replace(this.pattern, shown) : text;
  }

  /** Cleans every text inside plain data. */
  cleanAll<T extends Json>(value: T): T {
    if (typeof value === 'string') return this.clean(value) as T;
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.map((item) => this.cleanAll(item)) as T;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [this.clean(key), this.cleanAll(item)]),
    ) as T;
  }
}
