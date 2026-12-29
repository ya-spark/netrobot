import {
  type Core,
  definePlugin,
  healthy,
  type Json,
  PluginFailure,
  type Scope,
  type ToolInfo,
  type Tools,
} from '@netro-runtime/plugin-sdk';
import { isPublic } from '@netro-runtime/plugin-sdk/web';
import type { Browser } from 'playwright-core';
import { publicWeb } from './public-web.js';
import { Tab } from './tab.js';

/** A page waits this long, as a person may take their time to allow something on it. */
const longestIdle = 2 * 60 * 60_000;
const mostTabs = 5;

const page = { type: 'string', description: 'The page, such as "p1", from open_page.' };
const ref = {
  type: 'string',
  description: 'What it is about, as named in the text of the page, such as "e12" for [ref=e12].',
};
const input = (properties: { [name: string]: Json }, required = Object.keys(properties)): Json => ({
  type: 'object',
  properties,
  required,
});

const tools: ToolInfo[] = [
  {
    name: 'open_page',
    description:
      'Opens a website in a browser that is not signed in anywhere, and gives what it shows. Use it when a page has to be clicked or filled in, or cannot be read in another way.',
    input: input({ url: { type: 'string', description: 'The whole address.' } }),
  },
  {
    name: 'look_at_page',
    description: 'Gives what an open page shows now.',
    input: input({ page, from: { type: 'integer', description: 'Where to go on, from "next".' } }, [
      'page',
    ]),
  },
  {
    name: 'press',
    description:
      'Presses a link, a button or a tab. In a search field, it presses Enter. It cannot send personal details, post or buy. Use send_form for that, also to go to the next step of a form.',
    input: input({ page, ref }),
  },
  {
    name: 'fill_in',
    description:
      'Fills in a field of a form. Nothing is sent yet, and after personal details the page loads nothing new until send_form. For a box to tick, give "yes" or "no". For a list, give the option.',
    input: input({ page, ref, value: { type: 'string' } }),
  },
  {
    name: 'send_form',
    description:
      'Presses the button that sends a form, goes to its next step, posts or buys something. The user sees all of what is in the form and decides. Fill in everything first.',
    input: input({ page, ref }),
  },
];

export interface BrowserOptions {
  /** Which addresses may be reached. Only the public web, unless a test says otherwise. */
  allowed?: (address: string) => boolean;
  /** The program, if it is not one that is found by itself. */
  program?: string | undefined;
}

/** Opens Chrome, or Edge, which every Windows has. */
async function launch(proxy: string, program: string | undefined): Promise<Browser> {
  const { chromium } = await import('playwright-core');
  const options = {
    // Chrome cannot shut itself in when it runs as the administrator of Linux.
    chromiumSandbox: process.getuid?.() !== 0,
    // Also for this computer, which would otherwise be reached without it.
    proxy: { server: proxy, bypass: '<-loopback>' },
    // Two names for the same, because versions of Chrome differ in which one they know.
    args: ['webrtc', 'force-webrtc'].map(
      (name) => `--${name}-ip-handling-policy=disable_non_proxied_udp`,
    ),
  };
  const ways = program
    ? [{ executablePath: program }]
    : [{ channel: 'chrome' }, { channel: 'msedge' }];
  for (const way of ways) {
    const browser = await chromium.launch({ ...options, ...way }).catch(() => undefined);
    if (browser) return browser;
  }
  throw new PluginFailure(
    'unavailable',
    'There is no browser to use. Install Google Chrome or Microsoft Edge on the computer that NetroBot runs on.',
  );
}

export function browserTools(core: Core, { allowed = isPublic, program }: BrowserOptions = {}) {
  const tabs = new Map<string, { tab: Tab; owner: string }>();
  let running: Promise<{ browser: Browser; close(): Promise<void> }> | undefined;
  let number = 0;

  async function start() {
    const web = await publicWeb(allowed);
    try {
      const browser = await launch(web.address, program);
      browser.on('disconnected', () => {
        web.close();
        tabs.clear();
        running = undefined;
      });
      return { browser, close: () => browser.close() };
    } catch (error) {
      web.close();
      throw error;
    }
  }

  async function end(id: string): Promise<void> {
    const found = tabs.get(id);
    tabs.delete(id);
    await found?.tab.close();
    if (tabs.size === 0) await stop();
  }

  async function stop(): Promise<void> {
    const now = running;
    running = undefined;
    await (await now?.catch(() => undefined))?.close();
  }

  const clock = setInterval(() => {
    for (const [id, { tab }] of tabs) {
      if (Date.now() - tab.used > longestIdle) void end(id);
    }
  }, 60_000);
  clock.unref();

  const ownerOf = ({ workspaceId, agentId, userId }: Scope) =>
    `${workspaceId}/${agentId ?? userId ?? ''}`;

  async function open(scope: Scope, url: string): Promise<Json> {
    const owner = ownerOf(scope);
    const own = [...tabs].filter(([, one]) => one.owner === owner);
    // The one that was not used for longest makes room.
    own.sort(([, a], [, b]) => a.tab.used - b.tab.used);
    running ??= start();
    const { browser } = await running.catch((error: unknown) => {
      running = undefined;
      throw error;
    });
    const id = `p${++number}`;
    const tab = await Tab.open(browser, await publicWeb(allowed));
    tabs.set(id, { tab, owner });
    if (own.length >= mostTabs) await end(own[0]![0]);
    try {
      await tab.go(url);
      return { page: id, ...(await tab.look()) };
    } catch (error) {
      await end(id);
      throw error;
    }
  }

  async function call(scope: Scope, id: string, tool: string, given: Record<string, unknown>) {
    const text = (name: string) => {
      const value = given[name];
      if (typeof value !== 'string') throw new PluginFailure('invalid', `Give "${name}".`);
      return value;
    };
    if (tool === 'open_page') return open(scope, text('url'));
    const found = tabs.get(text('page'));
    // Another agent's page is as good as none.
    if (!found || found.owner !== ownerOf(scope)) {
      throw new PluginFailure('not_found', 'That page is closed. Open it again.');
    }
    const { tab } = found;
    if (tool === 'look_at_page') {
      return tab.look(typeof given['from'] === 'number' ? Math.max(0, given['from']) : 0);
    }
    if (tool === 'fill_in') await tab.fill(text('ref'), text('value'));
    else if (tool === 'press') await tab.press(text('ref'));
    else if (tool === 'send_form') {
      const ref = text('ref');
      const { address, button, goesTo, fields, hidden, earlier, buys } = await tab.form(ref);
      const site = new URL(address).host;
      const lines = (list: typeof fields) => list.map(({ field, value }) => `${field}: ${value}`);
      const details = {
        page: address,
        button,
        // Said only if it is somewhere else, which a person would not expect.
        ...(goesTo && new URL(goesTo).host !== site && { 'goes to': goesTo }),
        form: lines(fields),
        ...(hidden.length > 0 && { 'not shown on the page': lines(hidden) }),
        ...(earlier.length > 0 && { 'filled in earlier': lines(earlier) }),
      };
      await core.act(
        scope,
        id,
        {
          name: 'browser.send',
          effect: buys ? 'spend' : 'post',
          summary: `Press "${button}" on ${site}`,
          details,
          targets: { site: [site] },
        },
        async (allowed) => {
          if (JSON.stringify(allowed) !== JSON.stringify(details)) {
            throw new PluginFailure(
              'invalid',
              'The user changed the form. Fill it in as they want it, and send it again.',
            );
          }
          await tab.send(ref);
          return null;
        },
      );
    } else throw new PluginFailure('not_found', 'There is no such tool.');
    return tab.look();
  }

  const all: Tools = {
    ...healthy,
    list: async () => tools,
    call: async (scope, { id, tool, input }) =>
      call(scope, id, tool, (input ?? {}) as Record<string, unknown>),
  };
  return {
    tools: all,
    async stop() {
      clearInterval(clock);
      await Promise.all([...tabs.values()].map(({ tab }) => tab.close()));
      tabs.clear();
      await stop();
    },
  };
}

let now: ReturnType<typeof browserTools> | undefined;

export default definePlugin('tools', {
  async start(core) {
    now = browserTools(core, { program: process.env['NETROBOT_BROWSER'] });
    return now.tools;
  },
  async stop() {
    await now?.stop();
  },
});
