import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataFolder, NetroBot, originals, type PluginPackage, readPackages } from '@netrobot/core';
import { expect, test } from 'vitest';

test(
  'a form waits for the person, and is sent once after their yes',
  { timeout: 60_000 },
  async () => {
    const got: string[] = [];
    const server = createServer((request, response) => {
      if (request.method === 'POST') got.push(request.url!);
      response.setHeader('content-type', 'text/html');
      response.end(
        '<title>T</title><form method="post" action="/sent"><button>Send</button></form>',
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const root = await mkdtemp(join(tmpdir(), 'netrobot-'));
    const packages = [
      ...(await originals()),
      ...(await readPackages(fileURLToPath(new URL('../test-plugins/good/', import.meta.url)), {
        bundled: true,
      })),
    ].filter((item): item is PluginPackage => 'manifest' in item);
    // The real one, which may only for this test reach this computer.
    const own = new URL('../../../plugins/tools/browser/dist/index.js', import.meta.url).href;
    await writeFile(
      join(root, 'browser.mjs'),
      `import { browserTools } from '${own}';
     let made;
     export default { type: 'tools', start: async (core) => (made = browserTools(core,
       { allowed: (ip) => ip === '127.0.0.1', program: process.env.NETROBOT_BROWSER })).tools,
       stop: () => made.stop() };`,
    );
    const browser = packages.find(({ manifest }) => manifest.id === 'browser')!;
    Object.assign(browser, {
      folder: root,
      manifest: { ...browser.manifest, entry: './browser.mjs' },
    });

    const netrobot = await NetroBot.start({ folder: dataFolder(join(root, 'data')), packages });
    try {
      const person = netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
      const gateways = await netrobot.plugins.use('gateways');
      const { id } = await gateways.save(person, { name: 'Web', tools: [{ pluginId: 'browser' }] });
      const agent = await (
        await netrobot.plugins.use('agents')
      ).create(person, {
        name: 'Worker',
        role: '',
        instructions: 'Help.',
        model: { pluginId: 'example-models', model: 'echo' },
        gatewayIds: [id],
        skillIds: [],
      });
      const scope = netrobot.scopes.make({ workspaceId: 'home', agentId: agent.id, jobId: 'j' });
      const use = async (call: string, tool: string, input: object) =>
        (await gateways.call(scope, { id: call, tool, input: input as never })) as {
          page: string;
          text: string;
        };
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const { page, text } = await use('1', 'open_page', { url });
      const input = { page, ref: /button "Send" \[ref=(\w+)\]/.exec(text)![1]! };
      await expect(use('2', 'send_form', input)).rejects.toMatchObject({ code: 'needs_approval' });
      expect(got).toEqual([]);
      const [waiting] = await netrobot.rules.waiting(person);
      expect(waiting!.action.details).toMatchObject({ button: 'Send', page: url });
      await netrobot.rules.answer(person, waiting!.approvalId, 'allow');
      await use('2', 'send_form', input);
      await use('2', 'send_form', input);
      expect(got).toEqual(['/sent']);
    } finally {
      await netrobot.stop();
      server.close();
      await rm(root, { recursive: true, maxRetries: 5 });
    }
  },
);
