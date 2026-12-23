import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;
let provider: Server;
let address: string;
let asked: URLSearchParams[];
let gmail: PluginPackage;

beforeEach(async () => {
  asked = [];
  // A stand-in for the provider's sign-in service.
  provider = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => (body += part));
    request.on('end', () => {
      asked.push(new URLSearchParams(body));
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ access_token: 'short', refresh_token: 'long', expires_in: 3600 }),
      );
    });
  });
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done));
  address = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;

  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const packages = async (path: string) => {
    const root = fileURLToPath(new URL(path, import.meta.url));
    const found = await readPackages(root, { bundled: true, version: '0.5.0' });
    return found.filter((item): item is PluginPackage => 'manifest' in item);
  };
  const real = await packages('../../../plugins/');
  gmail = real.find(({ manifest }) => manifest.id === 'gmail')!;
  const spec = (gmail.manifest.signIn as { oauth: Record<string, string> }).oauth;
  spec.tokenUrl = `${address}/token`;
  spec.revokeUrl = `${address}/revoke`;
  netrobot = await NetroBot.start({
    folder,
    packages: [
      ...(await packages('../test-plugins/good/')).filter(
        (i) => !['gateways', 'safety'].includes(i.manifest.type),
      ),
      ...real.filter((i) => ['gateways', 'safety'].includes(i.manifest.type)),
      gmail,
    ],
  });
});
afterEach(async () => {
  await netrobot.stop();
  provider.close();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const back = 'http://127.0.0.1:4310/api/oauth/callback';
const keyFile = JSON.stringify({ installed: { client_id: 'me', client_secret: 'mine' } });
const server = async () =>
  (await netrobot.connections.list(person())).find(({ id }) => id === 'gmail')!;

test('a key file and a sign-in make a Gmail gateway, and disconnecting removes it', async () => {
  expect((await server()).signIn).toMatchObject({ hasKey: false, connected: false });
  expect((await server()).tools.map(({ name }) => name)).toContain('search_threads');
  await expect(netrobot.connections.setClient(person(), 'gmail', '{}')).rejects.toMatchObject({
    code: 'invalid',
  });
  const forWebsite = (uris: string[]) =>
    netrobot.connections.setClient(
      person(),
      'gmail',
      JSON.stringify({ web: { client_id: 'me', client_secret: 'mine', redirect_uris: uris } }),
    );
  await expect(forWebsite(['https://example.com/back'])).rejects.toMatchObject({ code: 'invalid' });
  await forWebsite([back]);
  await netrobot.connections.setClient(person(), 'gmail', keyFile);
  const url = new URL(await netrobot.connections.authorize(person(), 'gmail', back));
  expect(url.searchParams.get('client_id')).toBe('me');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const state = url.searchParams.get('state')!;

  await expect(netrobot.connections.finish('guess', 'code')).rejects.toMatchObject({
    code: 'not_allowed',
  });
  await netrobot.connections.finish(state, 'the-code');
  expect(asked[0]!.get('code')).toBe('the-code');
  await expect(netrobot.connections.finish(state, 'the-code')).rejects.toMatchObject({
    code: 'not_allowed',
  });

  const gateways = await netrobot.plugins.use('gateways');
  const [gateway] = await gateways.list(person());
  expect(gateway!.name).toBe('Gmail');
  const { signInId } = gateway!.tools[0]!;
  await expect(netrobot.connections.keys('gmail', signInId!)).resolves.toEqual({
    Authorization: 'Bearer short',
  });
  expect((await server()).signIn).toMatchObject({ connected: true });

  await netrobot.connections.disconnect(person(), 'gmail');
  expect(asked.at(-1)!.get('token')).toBe('long');
  expect(await gateways.list(person())).toEqual([]);
  await expect(netrobot.connections.keys('gmail', signInId!)).rejects.toMatchObject({
    code: 'not_found',
  });
});

test('mail that is sent can be allowed only for the people it names', async () => {
  const targets = (tool: string, input: object) =>
    netrobot.connections.targets('gmail', tool, input);
  expect(await netrobot.connections.effect('gmail', 'search_threads')).toBe('read');
  expect(await netrobot.connections.effect('gmail', 'trash_thread')).toBe('delete');
  expect(await netrobot.connections.effect('gmail', 'something_new')).toBe('run');
  expect(targets('send_message', { to: ['Sam@Example.com'], bcc: ['ana@example.com'] })).toEqual({
    recipient: ['ana@example.com', 'sam@example.com'],
  });
  // Who gets these is chosen by Gmail, so a rule about people must not cover them.
  expect(targets('send_message', { draftId: 'd1' })).toEqual({ message: ['d1'] });
  expect(targets('reply', { messageId: 'm1' })).toEqual({ message: ['m1'] });
  expect(targets('reply', { messageId: 'm1', to: ['sam@example.com'], replyAll: true })).toEqual({
    recipient: ['sam@example.com'],
    message: ['m1'],
  });
});

test('a pasted key makes a Web gateway, and its server really starts', async () => {
  const found = await readPackages(fileURLToPath(new URL('../../../plugins/', import.meta.url)), {
    bundled: true,
    version: '0.5.0',
  });
  const web = found.find((i) => 'manifest' in i && i.manifest.id === 'web') as PluginPackage;
  const added = await NetroBot.start({
    folder: dataFolder(join(folder.root, 'web')),
    packages: [
      ...found.filter((i): i is PluginPackage => 'manifest' in i && i.manifest.type === 'gateways'),
      web,
    ],
  });
  const scope = added.scopes.make({ workspaceId: 'home', userId: 'owner' });
  await added.connections.setKey(scope, 'web', 'tvly-test');
  const gateways = await added.plugins.use('gateways');
  const [gateway] = await gateways.list(scope);
  expect(gateway!.name).toBe('Web');
  const { pluginId, signInId } = gateway!.tools[0]!;
  const tools = await added.plugins.use('tools', pluginId, signInId);
  expect((await tools.list()).map(({ name }) => name).sort()).toEqual(['read_page', 'search_web']);
  await added.stop();
});
