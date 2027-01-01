import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sheet } from '@netrobot/api';
import { dataFolder, NetroBot, originals, type PluginPackage } from '@netrobot/core';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { brandOf } from './artefacts/brand.js';

let base: string;
let netrobot: NetroBot;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const found = await originals();
  netrobot = await NetroBot.start({
    folder: dataFolder(join(base, 'data')),
    packages: found.filter((item): item is PluginPackage => 'manifest' in item),
  });
  await netrobot.firstAgent(person());
});
afterEach(async () => {
  await netrobot.stop();
  await rm(base, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const agents = () => netrobot.plugins.use('agents');
const netro = async () => (await (await agents()).list(person()))[0]!.id;
const as = (agentId: string) =>
  netrobot.scopes.make({ workspaceId: 'home', agentId, jobId: 'job' });
const gateways = async () =>
  netrobot.artefacts.beside(netrobot.documents.beside(await netrobot.plugins.use('gateways')));
let calls = 0;
const use = async (agentId: string, tool: string, input: object, id = `job/${++calls}`) =>
  (await (await gateways()).call(as(agentId), { id, tool, input: input as never })) as {
    id: string;
    text: string;
    link: string;
    artefacts: { name: string }[];
  };

const northwind = {
  ...{ name: 'Northwind', accent: '#0f766e', text: '#111111', back: '#ffffff' },
  ...{ headings: 'Georgia', font: 'Calibri', footer: 'Northwind Ltd' },
};
const logo = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('what is new gets the usual brand, and keeps it until the person says so', async () => {
  const { artefacts, brands } = netrobot;
  const plain = await artefacts.create(person(), { name: 'Before' });
  const id = await brands.save(person(), undefined, northwind);
  await brands.setLogo(person(), id, logo);
  const offer = await artefacts.create(person(), { name: 'Offer' });
  const look = async (which: string) => {
    const { content } = await artefacts.get(person(), which);
    return brandOf('document', content);
  };
  expect(await look(plain)).toBeUndefined();
  expect(await look(offer)).toMatchObject({ id, accent: '#0f766e' });
  const { logo: pictureId } = (await look(offer))!;
  expect((await artefacts.file(person(), offer, pictureId)).type).toBe('image/png');

  // An editor does not know of it, and an agent writes without it.
  const content = { type: 'doc', content: [{ type: 'paragraph' }] };
  const saved = await artefacts.save(person(), offer, { revision: 1, content, name: 'Offer 2' });
  expect(saved.refreshed).toBe(false);
  expect(await look(offer)).toMatchObject({ id, logo: pictureId });

  await brands.save(person(), id, { ...northwind, accent: '#aa0000' });
  expect((await look(offer))!.accent).toBe('#0f766e');
  expect((await brands.list(person()))[0]).toMatchObject({ used: 1, isUsual: true });
  expect(await artefacts.restyle(person(), id)).toBe(1);
  expect((await look(offer))!.accent).toBe('#aa0000');

  const word = unzipSync((await artefacts.export(person(), offer)).bytes);
  expect(strFromU8(word['word/styles.xml']!)).toContain('AA0000');
  expect(Object.keys(word).some((name) => name.startsWith('word/media/'))).toBe(true);

  await artefacts.setBrand(person(), offer, null);
  expect(await look(offer)).toBeUndefined();
  await brands.delete(person(), id);
  await expect(artefacts.setBrand(person(), offer, id)).rejects.toMatchObject({
    code: 'not_found',
  });
});

test('a template asks for what goes in it, and the person can make their own', async () => {
  const { artefacts, brands } = netrobot;
  await brands.save(person(), undefined, northwind);
  const all = await artefacts.templates(person());
  expect(all.map(({ id }) => id)).toEqual(['proposal', 'solution', 'pitch', 'calculation']);
  expect(all[0]!.fields).toEqual(['Client', 'Project', 'Your name', 'Date']);
  const id = await artefacts.create(person(), {
    template: 'proposal',
    fill: { client: 'Acme', Project: 'A $& bridge' },
  });
  const made = await artefacts.get(person(), id);
  expect(made.name).toBe('Proposal for Acme');
  const text = JSON.stringify(made.content);
  expect(text).toContain('A $& bridge');
  expect(text).toContain('{{Your name}}');
  expect(text).not.toContain('{{Date}}');

  const own = await artefacts.toTemplate(person(), id);
  expect((await artefacts.list(person())).map((one) => one.id)).toEqual([id]);
  expect((await artefacts.templates(person()))[0]).toMatchObject({
    ...{ id: own, isOwn: true, fields: ['Your name'] },
  });
  const next = await artefacts.create(person(), { template: own, fill: { 'Your name': 'Sam' } });
  expect(JSON.stringify((await artefacts.get(person(), next)).content)).toContain('Sam');
  await expect(artefacts.create(person(), { template: id })).rejects.toMatchObject({
    code: 'not_found',
  });

  const deck = await artefacts.create(person(), { template: 'pitch' });
  expect((await artefacts.get(person(), deck)).content).toMatchObject({
    theme: 'brand',
    brand: { name: 'Northwind' },
  });
  const sheet = await artefacts.create(person(), { template: 'calculation' });
  const { tabs } = (await artefacts.get(person(), sheet)).content as Sheet;
  expect(tabs[0]!.cells['B19']).toMatchObject({ out: '44,044.00' });
  expect(tabs[0]!.cells['A4']!.look!.fill).toBe('#0f766e');
});

test('an agent starts from a template, in the brand of the person', async () => {
  const { artefacts, brands } = netrobot;
  await brands.save(person(), undefined, northwind);
  const id = await netro();
  const listed = (await use(id, 'list_artefacts', {})) as unknown as {
    templates: { id: string; fill: string[] }[];
  };
  expect(listed.templates[0]).toMatchObject({ id: 'proposal' });
  expect((await use(id, 'read_artefact', { artefact: 'proposal' })).text).toContain('{{Client}}');
  const made = await use(id, 'create_artefact', {
    ...{ name: 'For Acme', template: 'Proposal', fill: { Client: 'Acme' } },
  });
  expect(made).toMatchObject({ still_to_fill: ['Project', 'Your name'] });
  const deck = await use(id, 'create_artefact', {
    ...{ name: 'Talk', theme: 'plain', slides: [{ layout: 'title', title: 'Hi' }] },
  });
  await use(id, 'change_artefact', { artefact: deck.id, slides: [{ layout: 'text', title: 'A' }] });
  expect((await artefacts.get(person(), deck.id)).content).toMatchObject({
    ...{ theme: 'brand', brand: { name: 'Northwind' }, slides: [{ title: 'A' }] },
  });
});
