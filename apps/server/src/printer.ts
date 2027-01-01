import { PluginFailure } from '@netro-runtime/contracts';
import type { DrawOrder, Printer, PrintOrder } from '@netrobot/core';
import { zipSync } from 'fflate';

const page = { width: 1280, height: 720 };
/** Sharp enough for a large screen: a slide is 1920 pixels wide. */
const sharpness = 1.5;
const longest = 90_000;

export interface PrinterOptions {
  /** A service that prints, such as the one beside NetroBot in Docker. */
  url?: string | undefined;
  /** A browser on this computer, if it is not one that is found by itself. */
  program?: string | undefined;
}

type Draw = (job: Omit<PrintOrder, 'as'> | Omit<DrawOrder, 'as'>) => string;

const noBrowser = () =>
  new PluginFailure(
    'unavailable',
    'There is no browser to make this with. Install Google Chrome or Microsoft Edge on the computer that NetroBot runs on.',
  );

/** By one service, so that nothing that is not ours runs beside the data. */
async function printThere(url: string, html: string, as: PrintOrder['as']): Promise<Uint8Array> {
  const reply = await fetch(`${url}/${as}`, {
    method: 'POST',
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: html,
    signal: AbortSignal.timeout(longest),
  }).catch(() => undefined);
  if (!reply?.ok) {
    throw new PluginFailure('failed', 'The file could not be made just now. Try again.');
  }
  return new Uint8Array(await reply.arrayBuffer());
}

async function printHere(
  program: string | undefined,
  html: string,
  as: PrintOrder['as'],
): Promise<Uint8Array> {
  const { chromium } = await import('playwright-core');
  const ways = program
    ? [{ executablePath: program }]
    : [{ channel: 'chrome' }, { channel: 'msedge' }];
  for (const way of ways) {
    const browser = await chromium
      .launch({ chromiumSandbox: process.getuid?.() !== 0, ...way })
      .catch(() => undefined);
    if (!browser) continue;
    try {
      const context = await browser.newContext({
        ...{ viewport: page, deviceScaleFactor: sharpness, javaScriptEnabled: false },
        offline: true,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(longest);
      await tab.setContent(html, { waitUntil: 'load' });
      if (as === 'pdf') return await tab.pdf({ preferCSSPageSize: true, printBackground: true });
      const slides = await tab.locator('.print-slide').all();
      const files: Record<string, Uint8Array> = {};
      for (const [at, slide] of slides.entries()) {
        files[pictureName(at, slides.length)] = await slide.screenshot();
      }
      return zipSync(files, { level: 0 });
    } finally {
      await browser.close();
    }
  }
  throw noBrowser();
}

/** In the order of the slides, also where files are sorted by name. */
const pictureName = (at: number, count: number) =>
  `slide-${String(at + 1).padStart(String(count).length, '0')}.png`;

/** Makes files of artefacts with a browser that nobody sees, one after another. */
export function printer({ url, program }: PrinterOptions): Printer {
  let last: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return async ({ as, ...job }) => {
    if (waiting >= 10) {
      throw new PluginFailure('failed', 'Many files are being made. Try again in a minute.');
    }
    waiting++;
    const work = last.then(async () => {
      // Made by the build of the web app, which draws the same on the screen.
      const made = new URL('../dist/print/print.js', import.meta.url).href;
      const { printPage } = (await import(made)) as { printPage: Draw };
      const html = printPage(job);
      return url ? printThere(url, html, as) : printHere(program, html, as);
    });
    last = work.catch(() => undefined).finally(() => waiting--);
    return work;
  };
}
