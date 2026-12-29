import { type Json, PluginFailure } from '@netro-runtime/plugin-sdk';
import type { Browser, BrowserContext, Locator, Page, Route } from 'playwright-core';
import { type Found, inspect } from './element.js';
import type { publicWeb } from './public-web.js';

type Web = Awaited<ReturnType<typeof publicWeb>>;

/** The longest text of a page that is given at once. */
const longest = 20_000;
const patience = 10_000;

/** What is behind a button, for a person to read before it is pressed. */
export interface Form extends Pick<Found, 'button' | 'goesTo' | 'fields' | 'hidden' | 'buys'> {
  address: string;
  /** What was filled in before and is not in the form any more. The page may still have it. */
  earlier: Found['fields'];
}

const invalid = (text: string) => new PluginFailure('invalid', text);

/**
 * One page, as an agent uses it. It has cookies of its own and is signed in nowhere. Once something
 * was pressed or typed, only reading goes through. Once it was something about a person, not even
 * that does, because an address can carry it too. Both last until a person allowed it to be sent.
 */
export class Tab {
  used = Date.now();
  /** Something was pressed or typed, so from here on what a page sends may be the agent's doing. */
  private touched = false;
  private typed = false;
  /** What was typed that a person has not allowed to be sent, by where it was. */
  private readonly held = new Map<string, { field: string; value: string }>();
  private sending = false;
  private stopped: string[] = [];
  private said: string[] = [];

  private constructor(
    private readonly context: BrowserContext,
    private page: Page,
    private readonly web: Web,
  ) {}

  static async open(browser: Browser, web: Web): Promise<Tab> {
    const context = await browser.newContext({
      acceptDownloads: false,
      proxy: { server: web.address, bypass: '<-loopback>' },
      // Requests of these are not seen by the page's own rules.
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 900 },
    });
    context.setDefaultTimeout(patience);
    const tab = new Tab(context, await context.newPage(), web);
    // Calls between browsers go around the proxy. The program is told not to make them, and in case
    // it does not know that word, pages do not have them either.
    await context.addInitScript(() => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
        Reflect.deleteProperty(globalThis, name);
      }
    });
    await context.route('**/*', (route) => tab.pass(route));
    await context.routeWebSocket('**/*', (socket) => void socket.close());
    tab.watch(tab.page);
    context.on('page', (page) => {
      // It could load nothing, and what was filled in is in the window before it.
      if (tab.held.size && !tab.sending) return void page.close().catch(() => {});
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
    if (this.sending || !this.touched || (reads && !this.held.size)) {
      return route.continue().catch(() => {});
    }
    this.stopped.push(new URL(request.url()).host);
    // Stopped like this, a page stays where it was instead of showing an error.
    return route
      .abort(request.isNavigationRequest() ? 'aborted' : 'blockedbyclient')
      .catch(() => {});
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
        notSent: `The page tried to send something to ${stopped.join(', ')}, and it was stopped. ${
          this.held.size
            ? 'Nothing leaves this page now, because something was filled in that the user has not allowed to be sent. Fill in the rest, and use send_form with what sends it or goes to the next step. To leave without sending, use open_page.'
            : 'If that is what the user wants, use send_form with what you pressed. Otherwise go on.'
        }`,
      }),
    };
  }

  async fill(ref: string, value: string): Promise<void> {
    const found = await this.find(ref);
    const { kind, name, personal } = await found.evaluate(inspect);
    if (kind === 'secret') {
      throw new PluginFailure(
        'not_allowed',
        'Passwords, codes and card numbers are never typed here. The user has to do this part.',
      );
    }
    if (kind === 'file')
      throw invalid('A file cannot be added here. The user has to do this part.');
    this.touched = this.typed = true;
    // Before it is filled in, because a page can send it with the first letter.
    const ticks = !/^(no|off|false|)$/i.test(value.trim());
    if (personal) this.hold(ref, name, kind === 'check' ? (ticks ? 'yes' : 'no') : value);
    if (kind === 'check') await found.setChecked(ticks);
    else if (kind === 'select') {
      await found.selectOption({ label: value }).catch(() => found.selectOption(value));
    } else await found.fill(value);
    await this.settle(300);
  }

  private hold(ref: string, field: string, value: string): void {
    this.held.set(`${this.address} ${ref}`, { field, value });
    // Chrome has ways to load a page ahead that `pass` never sees, so the way out is shut too.
    this.web.shut(true);
  }

  /** Presses something that sends nothing. A search is like opening a link. */
  async press(ref: string): Promise<void> {
    const found = await this.find(ref);
    const { submits, kind, name, personal } = await found.evaluate(inspect);
    if (submits === 'details' || (submits === 'search' && this.held.size > 0)) {
      throw new PluginFailure(
        'not_allowed',
        'This sends a form. Use send_form, which asks the user first. Do so only if the user wants it sent.',
      );
    }
    this.touched = true;
    if (kind === 'check' && personal) this.hold(ref, name, 'pressed');
    await this.act(found);
  }

  /** What would be sent by pressing something, for a person to read. */
  async form(ref: string): Promise<Form> {
    const found = await this.find(ref);
    const { button, goesTo, fields, hidden, buys } = await found.evaluate(inspect);
    const earlier = [...this.held.values()].filter(
      (one) => !fields.some(({ field, value }) => field === one.field && value === one.value),
    );
    return { address: this.address, button, goesTo, fields, hidden, earlier, buys };
  }

  /** Presses something after a person allowed what `form` said. */
  async send(ref: string): Promise<void> {
    const found = await this.find(ref);
    this.sending = true;
    this.web.shut(false);
    try {
      await this.act(found);
      await this.settle(1000);
      // All of it was in what the person allowed.
      this.held.clear();
    } finally {
      this.sending = false;
      this.web.shut(this.held.size > 0);
      this.touched = true;
    }
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => {});
    this.web.close();
  }

  private async act(found: Locator): Promise<void> {
    try {
      const { enters } = await found.evaluate(inspect);
      // In a field, such as one to search with, Enter is what sends it off.
      await (enters ? found.press('Enter') : found.click());
    } catch {
      throw new PluginFailure('failed', 'That could not be pressed. Look at the page again.');
    }
    await this.settle();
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
