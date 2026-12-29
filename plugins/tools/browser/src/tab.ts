import { type Json, PluginFailure } from '@netro-runtime/plugin-sdk';
import type { Browser, BrowserContext, Locator, Page, Route } from 'playwright-core';

/** The longest text of a page that is given at once. */
const longest = 20_000;
const patience = 10_000;

/** What is behind a button, as the page itself has it. */
export interface Form {
  address: string;
  button: string;
  /** Every field a person would see, with what is in it. */
  fields: { field: string; value: string }[];
  /** Something is bought, as far as the page shows. */
  buys: boolean;
}

/** What pressing something would do, as far as the page says. */
type Pressed = 'nothing' | 'searches' | 'sends';

const invalid = (text: string) => new PluginFailure('invalid', text);

/**
 * One page, as an agent uses it. It has cookies of its own and is signed in nowhere. Until a
 * person allowed it, nothing that was typed or pressed is sent: only reading goes through.
 */
export class Tab {
  used = Date.now();
  /** Something was pressed or typed, so from here on what a page sends may be the agent's doing. */
  private touched = false;
  private typed = false;
  private sending = false;
  private stopped: string[] = [];
  private said: string[] = [];

  private constructor(
    private readonly context: BrowserContext,
    private page: Page,
  ) {}

  static async open(browser: Browser): Promise<Tab> {
    const context = await browser.newContext({
      acceptDownloads: false,
      // Requests of these are not seen by the page's own rules.
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 900 },
    });
    context.setDefaultTimeout(patience);
    const tab = new Tab(context, await context.newPage());
    await context.route('**/*', (route) => tab.pass(route));
    await context.routeWebSocket('**/*', (socket) => void socket.close());
    tab.watch(tab.page);
    context.on('page', (page) => {
      // A new window takes the place of the one before it.
      tab.page = page;
      tab.watch(page);
    });
    return tab;
  }

  get address(): string {
    return this.page.url();
  }

  private watch(page: Page): void {
    page.on('dialog', (dialog) => {
      this.said.push(dialog.message().slice(0, 500));
      // "Are you sure?" is a yes only for what a person allowed.
      void (this.sending ? dialog.accept() : dialog.dismiss()).catch(() => {});
    });
    page.on('close', () => {
      const left = this.context.pages().at(-1);
      if (page === this.page && left) this.page = left;
    });
    page.on('framenavigated', (frame) => {
      // A page that was only opened may load itself as it likes, if nothing was typed before.
      if (frame === page.mainFrame() && !this.typed && !this.sending) this.touched = false;
    });
  }

  private async pass(route: Route): Promise<void> {
    const request = route.request();
    const reads = ['GET', 'HEAD', 'OPTIONS'].includes(request.method());
    if (reads || this.sending || !this.touched) return route.continue().catch(() => {});
    this.stopped.push(new URL(request.url()).host);
    return route.abort('blockedbyclient').catch(() => {});
  }

  async go(address: string): Promise<void> {
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
      throw invalid('Give the whole address of a web page, such as https://example.com.');
    }
    try {
      await this.page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    } catch (error) {
      const reason = /net::(\w+)/.exec(String(error))?.[1];
      throw new PluginFailure('failed', `The page did not open${reason ? ` (${reason})` : ''}.`);
    }
    await this.settle();
  }

  /** What the page shows, with a name for each thing that can be pressed or filled in. */
  async look(from = 0): Promise<{ [name: string]: Json }> {
    this.used = Date.now();
    const text = await this.page.ariaSnapshot({ mode: 'ai' });
    const end = from + longest;
    const [stopped, said] = [[...new Set(this.stopped)], this.said];
    [this.stopped, this.said] = [[], []];
    return {
      address: this.address,
      title: await this.page.title(),
      text: text.slice(from, end),
      ...(text.length > end && { next: end }),
      ...(said.length > 0 && { messages: said }),
      ...(stopped.length > 0 && {
        notSent: `The page tried to send something to ${stopped.join(', ')}, and it was stopped. If that is what the user wants, use send_form with what you pressed. Otherwise go on.`,
      }),
    };
  }

  async fill(ref: string, value: string): Promise<void> {
    const found = await this.find(ref);
    const kind = await found.evaluate((element) => {
      const field = element as HTMLInputElement;
      const hint = `${field.autocomplete ?? ''} ${field.name ?? ''} ${field.id ?? ''}`;
      if (field.type === 'password' || /\bcc-|card.?(num|no)|cvc|cvv|one-time-code/i.test(hint)) {
        return 'secret';
      }
      if (field.type === 'file') return 'file';
      if (field.type === 'checkbox' || field.type === 'radio') return 'check';
      return element.tagName === 'SELECT' ? 'select' : 'text';
    });
    if (kind === 'secret') {
      throw new PluginFailure(
        'not_allowed',
        'Passwords, codes and card numbers are never typed here. The user has to do this part.',
      );
    }
    if (kind === 'file')
      throw invalid('A file cannot be added here. The user has to do this part.');
    this.touched = this.typed = true;
    if (kind === 'check') await found.setChecked(!/^(no|off|false|)$/i.test(value.trim()));
    else if (kind === 'select') {
      await found.selectOption({ label: value }).catch(() => found.selectOption(value));
    } else await found.fill(value);
    await this.settle(300);
  }

  /** Presses something that sends nothing. A search is like opening a link. */
  async press(ref: string): Promise<void> {
    const found = await this.find(ref);
    if ((await this.does(found)) === 'sends') {
      throw new PluginFailure(
        'not_allowed',
        'This sends a form. Use send_form, which asks the user first. Do so only if the user wants it sent.',
      );
    }
    this.touched = true;
    await this.act(found);
  }

  /** What would be sent by pressing something, for a person to read. */
  async form(ref: string): Promise<Form> {
    const found = await this.find(ref);
    const { button, fields, buys } = await found.evaluate((element) => {
      const text = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
      // The words of a label, without what is in a field inside it.
      const labelled = (label: HTMLLabelElement) => {
        const copy = label.cloneNode(true) as HTMLLabelElement;
        for (const field of copy.querySelectorAll('select, textarea, input')) field.remove();
        return copy.textContent;
      };
      const own = element as HTMLInputElement;
      const all = [...(own.form ?? document).querySelectorAll('input, textarea, select')];
      const listed: { field: string; value: string }[] = [];
      let card = false;
      for (const item of all) {
        const field = item as HTMLInputElement;
        if (['hidden', 'submit', 'button', 'image', 'reset'].includes(field.type)) continue;
        if (/\bcc-/.test(field.autocomplete ?? '')) card = true;
        const name =
          text(field.getAttribute('aria-label')) ||
          text([...(field.labels ?? [])].map(labelled).join(' ')) ||
          text(field.placeholder) ||
          field.name ||
          'A field without a name';
        const select = item as unknown as HTMLSelectElement;
        const value =
          field.type === 'password'
            ? field.value && '(hidden)'
            : field.type === 'checkbox' || field.type === 'radio'
              ? field.checked
                ? 'yes'
                : 'no'
              : item.tagName === 'SELECT'
                ? [...select.selectedOptions].map((option) => text(option.textContent)).join(', ')
                : field.value;
        listed.push({ field: name, value });
      }
      const said = text(element.getAttribute('aria-label')) || text(element.textContent);
      const words = said || text(own.value) || 'a button without a name';
      const pays =
        /\b(buy|pay|purchase|order|checkout|check out|subscribe|donate|book|bid|kaufen|bestellen|acheter|payer|comprar|pagar)\b/i;
      return { button: words.slice(0, 200), fields: listed, buys: card || pays.test(words) };
    });
    return { address: this.address, button, fields, buys };
  }

  /** Presses something after a person allowed what `form` said. */
  async send(ref: string): Promise<void> {
    const found = await this.find(ref);
    this.sending = true;
    try {
      await this.act(found);
      await this.settle(1000);
    } finally {
      this.sending = false;
      this.touched = true;
    }
  }

  close(): Promise<void> {
    return this.context.close().catch(() => {});
  }

  private async act(found: Locator): Promise<void> {
    try {
      const field = await found.evaluate((element) => {
        const { type } = element as HTMLInputElement;
        return (
          element.tagName === 'INPUT' && !/^(submit|button|image|checkbox|radio|reset)$/.test(type)
        );
      });
      // In a field, such as one to search with, Enter is what sends it off.
      await (field ? found.press('Enter') : found.click());
    } catch {
      throw new PluginFailure('failed', 'That could not be pressed. Look at the page again.');
    }
    await this.settle();
  }

  private does(found: Locator): Promise<Pressed> {
    return found.evaluate((element): Pressed => {
      const own = (element.closest('button, input, a') ?? element) as HTMLInputElement;
      const { form, type } = own;
      if (!form) return 'nothing';
      const enters = own.tagName === 'INPUT' && !/^(button|checkbox|radio|reset)$/.test(type);
      if (!enters && !(own.tagName === 'BUTTON' && type === 'submit')) return 'nothing';
      const method = own.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get';
      const personal = [...form.elements].some((item) =>
        /^(password|email|tel|file|textarea|date)$/.test((item as HTMLInputElement).type),
      );
      return method.toLowerCase() === 'get' && !personal ? 'searches' : 'sends';
    });
  }

  private async find(ref: string): Promise<Locator> {
    this.used = Date.now();
    if (!/^[\w-]{1,40}$/.test(ref)) throw invalid('Give a name such as "e12" from the page.');
    const found = this.page.locator(`aria-ref=${ref}`);
    // One that was given for an older look at the page is not there any more.
    if ((await found.count().catch(() => 0)) !== 1) {
      throw new PluginFailure('not_found', `There is no "${ref}" now. Look at the page again.`);
    }
    return found;
  }

  /** Waits a little for what a page does by itself, but never for one that never ends. */
  private async settle(ms = 700): Promise<void> {
    await this.page.waitForTimeout(ms).catch(() => {});
    await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    await this.page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => {});
  }
}
