import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  originals,
  restore,
  snapshot,
  openDatabase,
} from '@netrobot/core';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { typedPath } from './services/documents.js';

let base: string;
/** Where the person keeps their own files. */
let own: string;
let folder: DataFolder;
let netrobot: NetroBot;
let packages: PluginPackage[];

const start = async () => {
  netrobot = await NetroBot.start({ folder, packages: [...packages] });
};
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'netrobot-')));
  own = join(base, 'home', 'Papers');
  await mkdir(join(own, 'old'), { recursive: true });
  folder = dataFolder(join(base, 'home', 'data'));
  const found = await originals();
  packages = found.filter((item): item is PluginPackage => 'manifest' in item);
  await start();
  await netrobot.firstAgent(person());
});
afterEach(async () => {
  await netrobot.stop();
  vi.unstubAllGlobals();
  await rm(base, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const agents = () => netrobot.plugins.use('agents');
const libraries = () => netrobot.documents.list(person());
const netro = async () => (await (await agents()).list(person()))[0]!.id;
const agent = async (name = 'Other') =>
  (
    await (
      await agents()
    ).create(person(), { name, role: '', instructions: '', gatewayIds: [], skillIds: [] })
  ).id;
const as = (agentId: string) =>
  netrobot.scopes.make({ workspaceId: 'home', agentId, jobId: 'job' });
/** The gateways as a framework gets them. */
const gateways = async () => netrobot.documents.beside(await netrobot.plugins.use('gateways'));
const toolsOf = async (agentId: string) =>
  (await (await gateways()).toolsFor(as(agentId))).map(({ name }) => name);
let calls = 0;
async function use(agentId: string, tool: string, input: object, id = `job/${++calls}`) {
  return (await (await gateways()).call(as(agentId), { id, tool, input: input as never })) as never;
}
async function* bytes(text: string | Uint8Array) {
  yield typeof text === 'string' ? new TextEncoder().encode(text) : text;
}
const add = async (name: string, text: string | Uint8Array, library?: string) => {
  await netrobot.documents.setUp('home');
  return netrobot.documents.add(person(), library ?? (await libraries())[0]!.id, name, bytes(text));
};

/** A library with the person's own folder in it, for one agent. */
async function linked(agentId: string) {
  const id = await netrobot.documents.create(person(), 'Work');
  await netrobot.documents.link(person(), id, own);
  await netrobot.documents.give(person(), id, [agentId]);
  return id;
}
/** Asks, is told to wait, and tries again after the answer. */
async function asked(agentId: string, tool: string, input: object, edited?: object) {
  const id = `job/${++calls}`;
  await expect(use(agentId, tool, input, id)).rejects.toMatchObject({ code: 'needs_approval' });
  const [waiting] = await netrobot.rules.waiting(person());
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow', undefined, edited as never);
  return { waiting: waiting!, result: use(agentId, tool, input, id) as Promise<unknown> };
}

test('Netro has the default library, and another agent has nothing until it is given', async () => {
  await use(await netro(), 'list_documents', {});
  expect(await libraries()).toMatchObject([
    { name: 'Default library', agentIds: [await netro()], files: [], folders: [] },
  ]);
  await add('cv.md', 'Ten years of carpentry in Leeds.');
  expect(await toolsOf(await netro())).toContain('search_documents');
  expect(await use(await netro(), 'search_documents', { words: 'carpenter leeds' })).toEqual({
    found: [{ file: 'Default library/cv.md', from: 0, part: 'Ten years of carpentry in Leeds.' }],
  });

  const other = await agent();
  expect(await toolsOf(other)).toEqual([]);
  await expect(use(other, 'read_document', { file: 'Default library/cv.md' })).rejects.toThrow(
    'cannot use that tool',
  );
  const id = await linked(other);
  const refused = use(other, 'read_document', { file: 'Default library/cv.md' });
  await expect(refused).rejects.toThrow('You have: "Work"');
  await netrobot.documents.give(person(), id, []);
  expect(await toolsOf(other)).toEqual([]);
});

test('an agent can be kept to one folder of a library', async () => {
  await add('cv.md', 'Carpentry in Leeds.');
  const { id } = (await libraries())[0]!;
  await netrobot.documents.addFolder(person(), id, 'Homes');
  await netrobot.documents.add(person(), id, 'flat.md', bytes('A flat in Leeds.'), 'Homes');
  const other = await agent();
  const give = (folder: string) =>
    netrobot.documents.giveAgent(person(), other, [id], { [id]: folder });
  await expect(give('Gone')).rejects.toThrow('does not exist');
  await give('Homes');
  // Neither of these widens it.
  await netrobot.documents.give(person(), id, [await netro(), other]);
  await netrobot.documents.giveAgent(person(), other, [id]);
  expect((await libraries())[0]).toMatchObject({
    isDefault: true,
    agentFolders: { [other]: 'Homes' },
  });
  const file = 'Default library/Homes/flat.md';
  await vi.waitFor(async () =>
    expect(await use(other, 'list_documents', {})).toEqual({ files: [{ file }] }),
  );
  expect(await use(other, 'search_documents', { words: 'leeds' })).toMatchObject({
    found: [{ file }],
  });
  expect(await use(other, 'read_document', { file })).toMatchObject({ text: 'A flat in Leeds.' });
  for (const outside of ['cv.md', 'Homes/../cv.md', 'homes/flat.md', 'Homes2/x.md']) {
    await expect(
      use(other, 'read_document', { file: `Default library/${outside}` }),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(
      use(other, 'save_document', { file: `Default library/${outside}`, text: 'x' }),
    ).rejects.toThrow(/may only use|Save it as "Default library\/Homes\/name.md"/);
  }
  await give('');
  expect(await use(other, 'list_documents', {})).toMatchObject({
    files: [{ file }, { file: 'Default library/cv.md' }],
  });
});

test('Netro keeps what the person chose after a restart', async () => {
  await use(await netro(), 'list_documents', {});
  const [library] = await libraries();
  await netrobot.documents.give(person(), library!.id, []);
  await netrobot.stop();
  await start();
  expect(await toolsOf(await netro())).not.toContain('search_documents');
  expect(await libraries()).toHaveLength(1);
});

test('only a person changes libraries', async () => {
  const scope = as(await netro());
  for (const work of [
    netrobot.documents.list(scope),
    netrobot.documents.link(scope, 'x', own),
    netrobot.documents.browse(scope),
    netrobot.documents.giveAgent(scope, 'x', []),
  ]) {
    await expect(work).rejects.toThrow('Only you');
  }
});

test('reads PDF, Word and text files in a folder, and sees changes', async () => {
  const pdf = new URL('../test-files/invoice.pdf', import.meta.url);
  await writeFile(join(own, 'invoice.pdf'), await readFile(pdf));
  const xml =
    '<w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>Terms &amp; </w:t></w:r><w:r><w:t xml:space="preserve">conditions</w:t></w:r></w:p><w:p><w:r><w:t>Notice: 30 days</w:t></w:r></w:p></w:body></w:document>';
  await writeFile(
    join(own, 'old', 'contract.docx'),
    zipSync({ 'word/document.xml': new TextEncoder().encode(xml) }),
  );
  await writeFile(join(own, 'broken.pdf'), 'not a pdf');
  await writeFile(join(own, 'photo.png'), 'x');
  await writeFile(join(own, '.env.txt'), 'SECRET=1');
  const other = await agent();
  await linked(other);

  expect(await use(other, 'list_documents', {})).toEqual({
    files: [
      { file: 'Work/Papers/broken.pdf', cannotBeRead: expect.any(String) },
      { file: 'Work/Papers/invoice.pdf' },
      { file: 'Work/Papers/old/contract.docx' },
    ],
  });
  expect(await use(other, 'read_document', { file: 'Work/Papers/invoice.pdf' })).toMatchObject({
    text: expect.stringMatching(/^\[Page 1\]\n[^]*Invoice 4471/),
  });
  expect(
    await use(other, 'read_document', { file: 'Work/Papers/old/contract.docx' }),
  ).toMatchObject({ text: 'Terms & conditions\nNotice: 30 days\n' });
  expect(await use(other, 'search_documents', { words: 'notice "OR (' })).toMatchObject({
    found: [{ file: 'Work/Papers/old/contract.docx' }],
  });

  await rm(join(own, 'old', 'contract.docx'));
  await writeFile(join(own, 'new.txt'), 'A fresh notice');
  await vi.waitFor(async () =>
    expect(await use(other, 'search_documents', { words: 'notice' })).toMatchObject({
      found: [{ file: 'Work/Papers/new.txt' }],
    }),
  );
});

test('gives a long file in parts', async () => {
  await add('long.txt', 'a'.repeat(20_000) + 'the end');
  const read = (from?: number) =>
    netro().then((id) => use(id, 'read_document', { file: 'Default library/long.txt', from }));
  expect(await read()).toMatchObject({ next: 20_000 });
  expect(await read(20_000)).toEqual({ file: 'Default library/long.txt', text: 'the end' });
});

test.skipIf(process.platform === 'win32')(
  'nothing leads out of a granted folder, or to the data of NetroBot',
  async () => {
    await writeFile(join(base, 'outside.txt'), 'private');
    await writeFile(join(folder.root, 'plugin.txt'), 'private');
    await symlink(join(base, 'outside.txt'), join(own, 'link.txt'));
    await symlink(folder.root, join(own, 'data'));
    await symlink(base, join(own, 'up'));
    const other = await agent();
    const id = await linked(other);
    // The folder above holds the data of NetroBot too, and that part stays closed.
    await netrobot.documents.link(person(), id, join(base, 'home'));

    const listed = await use(other, 'list_documents', {});
    expect(listed).toEqual({ files: [] });
    expect(await use(other, 'search_documents', { words: 'private' })).toEqual({ found: [] });
    for (const file of [
      'Work/Papers/link.txt',
      'Work/Papers/up/outside.txt',
      'Work/Papers/data/plugin.txt',
      'Work/Papers/../../outside.txt',
      'Work/Papers//../../outside.txt',
      'Work/../outside.txt',
      'Work/Papers/./link.txt',
      `Work/${base}/outside.txt`,
      `${base}/outside.txt`,
      'Work/home/data/plugin.txt',
      'Work/home/data/key',
      'Work/home/data/libraries/x.txt',
    ]) {
      await expect(use(other, 'read_document', { file }), file).rejects.toThrow();
    }
    for (const file of [
      'Work/Papers/up/new.txt',
      'Work/Papers/data/new.txt',
      'Work/home/data/new.txt',
    ]) {
      const { result } = await asked(other, 'save_document', { file, text: 'x' });
      await expect(result, file).rejects.toThrow('not a file in the library');
    }
    for (const file of ['Work/Papers/../new.txt', 'Work/sub/new.txt', 'Work/Papers/.bashrc.txt']) {
      await expect(use(other, 'save_document', { file, text: 'x' }), file).rejects.toThrow(
        'Save it',
      );
    }

    // A folder that was exchanged for a link afterwards is no longer the one that was chosen.
    await rename(own, join(base, 'moved'));
    await symlink(base, own);
    await expect(use(other, 'read_document', { file: 'Work/Papers/outside.txt' })).rejects.toThrow(
      'no longer there',
    );
  },
);

test('files can be put in folders, and are looked through one folder at a time', async () => {
  await use(await netro(), 'list_documents', {});
  const { id } = (await libraries())[0]!;
  const { documents } = netrobot;
  await documents.addFolder(person(), id, 'Jobs');
  await documents.addFolder(person(), id, 'Jobs/Old');
  await expect(documents.addFolder(person(), id, 'Jobs')).rejects.toThrow('already');
  await expect(documents.addFolder(person(), id, '../out')).rejects.toThrow('short name');
  await documents.add(person(), id, 'cv.md', bytes('Ten years of carpentry.'), 'Jobs/Old');
  await expect(documents.add(person(), id, 'a.md', bytes('x'), '../..')).rejects.toThrow();
  await writeFile(join(own, 'lease.txt'), 'The lease ends in June.');
  await writeFile(join(own, 'photo.jpg'), 'x');
  await documents.link(person(), id, own);

  const look = (path: string) => documents.look(person(), id, path);
  await vi.waitFor(async () =>
    expect(await look('Jobs/Old')).toMatchObject({
      levels: [
        { path: '', folders: ['Jobs', 'Papers'] },
        { path: 'Jobs', folders: ['Old'] },
        { path: 'Jobs/Old', folders: [] },
      ],
      isOwn: true,
      files: [{ name: 'cv.md', path: 'Jobs/Old/cv.md', isRead: true }],
    }),
  );
  await vi.waitFor(async () =>
    expect(await look('Papers')).toMatchObject({
      isOwn: false,
      others: 1,
      files: [{ path: 'Papers/lease.txt', isRead: true }],
    }),
  );
  await expect(look('Papers/../..')).rejects.toThrow('not a file in the library');
  expect(await documents.preview(person(), id, 'Papers/lease.txt')).toEqual({
    text: 'The lease ends in June.',
    isCut: false,
  });
  expect(await documents.try(person(), id, 'lease carpentry')).toEqual(
    expect.arrayContaining([
      { path: 'Papers/lease.txt', part: 'The lease ends in June.' },
      { path: 'Jobs/Old/cv.md', part: 'Ten years of carpentry.' },
    ]),
  );
  // An agent uses the same names.
  const file = 'Default library/Jobs/Old/cv.md';
  expect(await use(await netro(), 'read_document', { file })).toMatchObject({
    text: 'Ten years of carpentry.',
  });

  await expect(documents.removeFolder(person(), id, 'Papers/old')).rejects.toThrow('not changed');
  await documents.removeFolder(person(), id, 'Jobs');
  expect((await look('')).levels[0]!.folders).toEqual(['Papers']);
  await expect(use(await netro(), 'read_document', { file })).rejects.toThrow();
});

test('a folder of NetroBot itself, or a whole disk, cannot be added', async () => {
  await use(await netro(), 'list_documents', {});
  const [library] = await libraries();
  const link = (path: string) => netrobot.documents.link(person(), library!.id, path);
  await expect(link(folder.root)).rejects.toThrow('its own data');
  await expect(link(folder.files)).rejects.toThrow('its own data');
  await expect(link('/')).rejects.toThrow('whole disk');
  await expect(link(join(base, 'nothing'))).rejects.toThrow('no such folder');
  await expect(link('Papers')).rejects.toThrow('whole path');
  await link(own);
  await expect(link(own)).rejects.toThrow('already');
});

test('saving and changing wait for the person, and do exactly what was allowed', async () => {
  const other = await agent();
  await linked(other);
  const file = 'Work/Papers/note.md';
  const first = await asked(other, 'save_document', { file, text: 'Call Sam on Monday.' });
  expect(first.waiting.action).toMatchObject({
    summary: `Save the new file "${file}", in the folder ${own}`,
    details: { file, text: 'Call Sam on Monday.' },
  });
  expect(first.waiting.suggested[0]!.text).toBe('Other may save new documents in "Work"');
  expect(await first.result).toEqual({ saved: file });
  expect(await readFile(join(own, 'note.md'), 'utf8')).toBe('Call Sam on Monday.');

  const again = await asked(other, 'save_document', { file, text: 'Gone' });
  await expect(again.result).rejects.toThrow('already a file');

  const change = { file, old: 'Monday', new: '$& Tuesday' };
  expect(await (await asked(other, 'change_document', change)).result).toEqual({ changed: file });
  expect(await readFile(join(own, 'note.md'), 'utf8')).toBe('Call Sam on $& Tuesday.');
  const stale = await asked(other, 'change_document', change);
  await expect(stale.result).rejects.toThrow('not in the file');

  const edited = { file, old: 'Sam', new: 'Alex' };
  await (
    await asked(other, 'change_document', { file, old: 'Sam', new: 'Max' }, edited)
  ).result;
  expect(await readFile(join(own, 'note.md'), 'utf8')).toBe('Call Alex on $& Tuesday.');
  await expect(use(other, 'save_document', { file: 'Work/run.sh', text: 'x' })).rejects.toThrow(
    'Only these can be saved',
  );
});

test('an allowed save does nothing once the library is taken away', async () => {
  const other = await agent();
  const id = await linked(other);
  const input = { file: 'Work/Papers/late.md', text: 'x' };
  const callId = `job/${++calls}`;
  await expect(use(other, 'save_document', input, callId)).rejects.toThrow();
  const [waiting] = await netrobot.rules.waiting(person());
  await netrobot.documents.give(person(), id, []);
  await netrobot.rules.answer(person(), waiting!.approvalId, 'allow');
  await expect(use(other, 'save_document', input, callId)).rejects.toThrow('cannot use that tool');
  await expect(readFile(join(own, 'late.md'))).rejects.toThrow();
});

test('deleting a library or an agent leaves the folders of the person alone', async () => {
  await writeFile(join(own, 'mine.txt'), 'words');
  const other = await agent();
  const id = await linked(other);
  await use(other, 'list_documents', {});
  await (await agents()).delete(person(), other);
  await vi.waitFor(async () => {
    expect((await libraries()).find((library) => library.id === id)!.agentIds).toEqual([]);
  });
  await add('kept.txt', 'x', id);
  await netrobot.documents.delete(person(), id);
  expect((await libraries()).map(({ name }) => name)).not.toContain('Work');
  expect(await readFile(join(own, 'mine.txt'), 'utf8')).toBe('words');
});

test('added files are in a backup, and work after it is restored', async () => {
  await use(await netro(), 'list_documents', {});
  await add('cv.md', 'Carpentry');
  expect(await add('cv.md', 'Another')).toBe('cv (2).md');
  await expect(add('../x.md', 'x')).rejects.toThrow('cannot be used');
  await expect(add('x.exe', 'x')).rejects.toThrow('can read these');
  await netrobot.stop();
  const db = await openDatabase(folder.database);
  const file = await snapshot(db, folder, join(base, 'safe'));
  await db.destroy();
  await rm(folder.root, { recursive: true });
  await restore(file, folder);
  await start();
  expect(await use(await netro(), 'search_documents', { words: 'carpentry' })).toMatchObject({
    found: [{ file: 'Default library/cv.md' }],
  });
});

test('takes a path as Windows writes it', () => {
  const path = (typed: string) => typedPath(typed, '/home/me', 'linux');
  expect(path('"C:\\Users\\Me\\My Papers"')).toBe('/mnt/c/Users/Me/My Papers');
  expect(path('\\\\wsl.localhost\\Ubuntu\\home\\me')).toBe('/home/me');
  expect(path('~/Papers')).toBe('/home/me/Papers');
});
