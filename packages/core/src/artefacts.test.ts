import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deck, DocNode } from '@netrobot/api';
import {
  addressesIn,
  dataFolder,
  NetroBot,
  originals,
  type PluginPackage,
  type PrintOrder,
} from '@netrobot/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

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
  vi.useRealTimers();
  await netrobot.stop();
  await rm(base, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const agents = () => netrobot.plugins.use('agents');
const netro = async () => (await (await agents()).list(person()))[0]!.id;
const agent = async (name = 'Writer') =>
  (
    await (
      await agents()
    ).create(person(), { name, role: '', instructions: '', gatewayIds: [], skillIds: [] })
  ).id;
const as = (agentId: string) =>
  netrobot.scopes.make({ workspaceId: 'home', agentId, jobId: 'job' });
const gateways = async () =>
  netrobot.artefacts.beside(netrobot.documents.beside(await netrobot.plugins.use('gateways')));
const toolsOf = async (agentId: string) =>
  (await (await gateways()).toolsFor(as(agentId)))
    .map(({ name }) => name)
    .filter((name) => /artefact/.test(name));
let calls = 0;
const use = async (agentId: string, tool: string, input: object, id = `job/${++calls}`) =>
  (await (await gateways()).call(as(agentId), { id, tool, input: input as never })) as {
    id: string;
    text: string;
    link: string;
    artefacts: { name: string }[];
  };
const doc = (...lines: string[]): DocNode => ({
  type: 'doc',
  content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

test('the person writes, and every sitting is a version that can come back', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:00:00Z') });
  const { artefacts } = netrobot;
  const id = await artefacts.create(person(), { folder: ' Work ' });
  const first = await artefacts.save(person(), id, { revision: 1, content: doc('One') });
  const second = await artefacts.save(person(), id, {
    revision: first.revision,
    content: doc('One', 'Two'),
    name: 'Plan',
  });
  expect(second).toMatchObject({ name: 'Plan', folder: 'Work', preview: 'One\nTwo', revision: 3 });
  expect(await artefacts.versions(person(), id)).toHaveLength(1);
  // What another window did not see is not overwritten.
  await expect(
    artefacts.save(person(), id, { revision: 1, content: doc('Old') }),
  ).rejects.toMatchObject({ code: 'invalid' });

  vi.setSystemTime(new Date('2027-01-01T11:00:00Z'));
  await artefacts.save(person(), id, { revision: 3, content: doc('Three') });
  await artefacts.restore(person(), id, 1);
  expect((await artefacts.get(person(), id)).content).toEqual(doc('One', 'Two'));
  expect((await artefacts.versions(person(), id)).map(({ version }) => version)).toEqual([3, 2, 1]);
  expect(await artefacts.version(person(), id, 2)).toEqual(doc('Three'));

  await artefacts.delete(person(), id);
  expect(await artefacts.list(person())).toEqual([]);
  await expect(artefacts.get(person(), id)).rejects.toMatchObject({ code: 'not_found' });
});

test('agents have only the tools they were given', async () => {
  const [main, other] = [await netro(), await agent()];
  const { artefacts } = netrobot;
  expect(await toolsOf(main)).toEqual([
    'list_artefacts',
    'read_artefact',
    'create_artefact',
    'change_artefact',
    'export_artefact',
  ]);
  expect(await toolsOf(other)).toEqual([]);
  await artefacts.giveAgent(person(), other, 'read');
  expect(await toolsOf(other)).toEqual(['list_artefacts', 'read_artefact']);
  await expect(use(other, 'create_artefact', { name: 'x', text: 'y' })).rejects.toMatchObject({
    code: 'not_allowed',
  });
  expect(await artefacts.access(person())).toEqual({ [main]: 'write', [other]: 'read' });
  await artefacts.giveAgent(person(), main, 'none');
  expect(await toolsOf(main)).toEqual([]);
  await expect(artefacts.list(as(main))).rejects.toMatchObject({ code: 'not_allowed' });
});

test('an agent writes a document and changes it without asking', async () => {
  const id = await agent();
  const { artefacts } = netrobot;
  await artefacts.giveAgent(person(), id, 'write');
  const made = await use(id, 'create_artefact', {
    name: 'Report',
    text: '# Sales\n\nThey went up.\n\n![x](picture:made-up)',
  });
  expect(made.link).toBe(`#/artefacts/${made.id}`);
  await use(id, 'change_artefact', { artefact: 'report', old: 'went up', new: 'went **down**' });
  expect((await use(id, 'read_artefact', { artefact: made.link })).text).toBe(
    '# Sales\n\nThey went **down**.',
  );
  await expect(
    use(id, 'change_artefact', { artefact: made.id, old: 'nowhere', new: 'x' }),
  ).rejects.toMatchObject({ code: 'invalid' });
  expect((await use(id, 'list_artefacts', { words: 'sales DOWN' })).artefacts).toHaveLength(1);
  expect((await use(id, 'list_artefacts', { words: 'bananas' })).artefacts).toHaveLength(0);
  expect(await artefacts.versions(person(), made.id)).toMatchObject([
    { version: 2, by: 'Writer', isAgent: true },
    { version: 1, by: 'Writer', isAgent: true },
  ]);
  expect((await artefacts.list(person()))[0]).toMatchObject({ changedBy: 'Writer' });
});

test('saving one in a library asks first, and goes only where the agent may write', async () => {
  const id = await netro();
  const { artefacts, documents } = netrobot;
  const made = await use(id, 'create_artefact', { name: 'Report', text: 'Hello' });
  const input = { artefact: made.id, file: 'Default library/report.docx' };
  await expect(
    use(id, 'export_artefact', { artefact: made.id, file: 'Other/report.docx' }),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    use(id, 'export_artefact', { artefact: made.id, file: 'Default library/report.md' }),
  ).rejects.toMatchObject({ code: 'invalid' });
  await expect(use(id, 'export_artefact', input, 'job/export')).rejects.toMatchObject({
    code: 'needs_approval',
  });
  const [waiting] = await netrobot.rules.waiting(person());
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow');
  await use(id, 'export_artefact', input, 'job/export');
  const [library] = await documents.list(person());
  expect(library!.files.map(({ name }) => name)).toEqual(['report.docx']);
  const word = await artefacts.export(person(), made.id);
  expect(word.name).toBe('Report.docx');
  const imported = await artefacts.import(
    person(),
    'report.docx',
    await documents.download(person(), library!.id, 'report.docx'),
  );
  expect(imported).toMatchObject({ name: 'report', content: doc('Hello'), hasOriginal: true });
  expect((await artefacts.file(person(), imported.id)).bytes.length).toBeGreaterThan(1000);
  await expect(artefacts.import(person(), 'old.doc', new Uint8Array([1]))).rejects.toMatchObject({
    code: 'invalid',
  });
});

test('an agent makes slides and changes them one by one', async () => {
  const id = await netro();
  const { artefacts } = netrobot;
  const { id: deck } = await use(id, 'create_artefact', {
    name: 'Pitch',
    theme: 'dark',
    slides: [
      { layout: 'title', title: 'Pitch' },
      { layout: 'text', title: 'Why', text: '- One\n- Two' },
      { layout: 'picture', title: 'Us', picture: { id: 'made-up' } },
    ],
  });
  const slides = async () =>
    ((await artefacts.get(person(), deck)).content as Deck).slides.map(({ title }) => title);
  expect((await artefacts.list(person()))[0]).toMatchObject({
    kind: 'slides',
    preview: expect.stringContaining('Pitch\nWhy\nOne\nTwo') as string,
    cover: { theme: 'dark', slides: [{ title: 'Pitch' }] },
  });
  expect((await use(id, 'read_artefact', { artefact: deck })).text).toBe(
    `Theme: dark
Slide 1: {"layout":"title","title":"Pitch"}
Slide 2: {"layout":"text","title":"Why","text":"- One\\n- Two"}
Slide 3: {"layout":"picture","title":"Us"}`,
  );
  const change = (input: object) => use(id, 'change_artefact', { artefact: deck, ...input });
  await change({ slide: 2, content: { layout: 'quote', title: 'Sam', text: 'Good' } });
  // Some models write what is not text as text.
  await change({ slide: 0, do: 'add_after', content: '{"layout":"text","title":"First"}' });
  await change({ slide: 4, do: 'remove' });
  expect(await slides()).toEqual(['First', 'Pitch', 'Sam']);
  await expect(change({ slide: 9, do: 'remove' })).rejects.toMatchObject({ code: 'invalid' });
  await expect(change({})).rejects.toMatchObject({ code: 'invalid' });
  expect((await artefacts.export(person(), deck)).name).toBe('Pitch.pptx');
  await expect(
    use(id, 'export_artefact', { artefact: deck, file: 'Default library/a.docx' }),
  ).rejects.toMatchObject({ code: 'invalid' });
});

test('pictures belong to one document, and a copy has its own', async () => {
  const { artefacts } = netrobot;
  const id = await artefacts.create(person(), { name: 'Album' });
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  await expect(
    artefacts.addPicture(person(), id, 'x.svg', new TextEncoder().encode('<svg/>')),
  ).rejects.toMatchObject({ code: 'invalid' });
  const picture = await artefacts.addPicture(person(), id, 'icon.png', png);
  await artefacts.save(person(), id, {
    revision: 1,
    content: { type: 'doc', content: [{ type: 'picture', attrs: { id: picture, alt: 'Us' } }] },
  });
  const copy = await artefacts.copy(person(), id);
  await artefacts.delete(person(), id);
  const { content, name } = await artefacts.get(person(), copy);
  expect(name).toBe('Copy of Album');
  const own = String((content as DocNode).content![0]!.attrs!['id']);
  expect(own).not.toBe(picture);
  expect((await artefacts.file(person(), copy, own)).type).toBe('image/png');
});

const answered = async (id: string) => {
  for (;;) {
    const all = await netrobot.comments.list(person(), id);
    if (!all.working) return all;
    await new Promise((done) => setTimeout(done, 5));
  }
};

test('comments go to an agent in one go, and only accepted changes are made', async () => {
  const { artefacts, comments } = netrobot;
  const main = await netro();
  const other = await agent();
  await (
    await agents()
  ).update(person(), main, { model: { pluginId: 'models-ollama', model: 'x' } });
  const id = await artefacts.create(person(), { name: 'Plan' });
  await artefacts.save(person(), id, {
    revision: 1,
    content: doc('We start in May.', 'It is big.'),
  });
  const say = (text: string, quote: string) =>
    comments.add(person(), id, { text, place: { quote } });
  const first = await say('Use June', 'May');
  const second = await say('Too vague', 'big');
  const third = await say('Who pays?', 'start');
  await comments.add(person(), id, { text: 'Or July', threadId: first.threadId });
  const ids = [first, second, third].map(({ threadId }) => threadId);

  await expect(
    comments.send(person(), id, { threadIds: ids, agentId: other }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
  const answer = vi.spyOn(artefacts, 'answer').mockResolvedValue(
    `<answer comment="1"><say>July it is.</say><old>in May</old><new>in July</new></answer>
<answer comment="2"><say>With a number.</say><old>It is big.</old><new>It is **3 km**.</new></answer>`,
  );
  await comments.send(person(), id, { threadIds: ids, agentId: main, note: 'Be brief' });
  const { threads, problem } = await answered(id);
  expect(answer.mock.calls[0]![2][1]!.text).toContain('On these words: "May"\nThe owner: Use June');
  expect(problem).toContain('1 of 3');
  const said = threads.slice(0, 2).map(({ comments }) => comments.at(-1)!);
  expect(said[0]).toMatchObject({ from: 'agent', onlyMe: true, state: 'open', by: 'Netro' });
  // Nothing is changed yet.
  expect((await artefacts.get(person(), id)).content).toEqual(
    doc('We start in May.', 'It is big.'),
  );

  const decide = (at: number, accept: boolean) =>
    comments.decide(person(), id, { commentIds: [said[at]!.id], accept });
  await decide(1, false);
  expect(await decide(0, true)).toEqual({ missed: 0 });
  await expect(decide(0, true)).rejects.toMatchObject({ code: 'not_found' });
  expect((await artefacts.get(person(), id)).content).toEqual(
    doc('We start in July.', 'It is big.'),
  );
  expect((await comments.list(person(), id)).threads).toMatchObject([
    { resolved: true },
    { resolved: false },
    { resolved: false },
  ]);
  expect((await artefacts.versions(person(), id))[0]).toMatchObject({ by: 'Netro', isAgent: true });
  await comments.delete(person(), id, second.threadId);
  expect((await comments.list(person(), id)).threads).toHaveLength(2);
  await expect(comments.list(as(main), id)).rejects.toMatchObject({ code: 'not_allowed' });
});

test('files come from the printer, and only slides can be pictures', async () => {
  const { artefacts } = netrobot;
  const id = await artefacts.create(person(), {});
  await expect(artefacts.export(person(), id, { as: 'pdf' })).rejects.toMatchObject({
    code: 'unavailable',
  });
  const orders: PrintOrder[] = [];
  netrobot.printer = async (order) => {
    orders.push(order);
    return new Uint8Array([1]);
  };
  await artefacts.save(person(), id, { revision: 1, content: doc('One'), name: 'Plan' });
  expect(await artefacts.export(person(), id, { as: 'pdf', paper: 'letter' })).toMatchObject({
    name: 'Plan.pdf',
    type: 'application/pdf',
  });
  expect(orders).toMatchObject([{ kind: 'document', paper: 'letter', content: doc('One') }]);
  await expect(artefacts.export(person(), id, { as: 'png' })).rejects.toMatchObject({
    code: 'invalid',
  });
  const deck = await artefacts.create(person(), { kind: 'slides' });
  expect((await artefacts.export(person(), deck, { as: 'png', notes: true })).name).toMatch(
    /\.zip$/,
  );
  // What the speaker says is not in a picture that others get.
  expect(orders[1]).toMatchObject({ as: 'png', notes: false });
});

test('an agent sends one only if it has Gmail, and only after the person agreed', async () => {
  const id = await netro();
  const made = await use(id, 'create_artefact', { name: 'Offer', text: 'Hello' });
  expect(await toolsOf(id)).not.toContain('send_artefact');
  const real = await netrobot.plugins.use('gateways');
  const withMail = netrobot.artefacts.beside({
    ...real,
    toolsFor: async () => [{ name: 'send_message', description: '', input: {} }],
  } as unknown as typeof real);
  expect((await withMail.toolsFor(as(id))).map(({ name }) => name)).toContain('send_artefact');

  const connected = vi.spyOn(netrobot.mail, 'isConnected').mockResolvedValue(false);
  const sent = vi.spyOn(netrobot.mail, 'deliver').mockResolvedValue();
  const input = { artefact: made.id, to: 'a@b.example', subject: 'S', message: 'M', as: 'own' };
  await expect(use(id, 'send_artefact', input)).rejects.toMatchObject({ code: 'invalid' });
  connected.mockResolvedValue(true);
  await expect(use(id, 'send_artefact', { ...input, to: 'nobody' })).rejects.toMatchObject({
    code: 'invalid',
  });
  await expect(use(id, 'send_artefact', input, 'job/send')).rejects.toMatchObject({
    code: 'needs_approval',
  });
  expect(sent).not.toHaveBeenCalled();
  const [waiting] = await netrobot.rules.waiting(person());
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow');
  await use(id, 'send_artefact', input, 'job/send');
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0]![1]).toMatchObject({
    ...{ to: ['a@b.example'], subject: 'S', text: 'M' },
    files: [{ name: 'Offer.docx' }],
  });
});

test('addresses are read as people type them', () => {
  expect(addressesIn('a@b.c, d@e.f;a@b.c\n')).toEqual(['a@b.c', 'd@e.f']);
  for (const wrong of ['', 'you', 'You <a@b.c>']) expect(() => addressesIn(wrong)).toThrow();
});
