import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, posix } from 'node:path';
import {
  type Gateways,
  type Id,
  type Json,
  PluginFailure,
  type Safety,
  type Scope,
  toFailure,
  type ToolCall,
  type ToolInfo,
} from '@netro-runtime/contracts';
import {
  type ActivityLog,
  type DataFolder,
  type Gate,
  getOption,
  type Log,
  type Scopes,
  setOption,
} from '@netro-runtime/core';
import type {
  FolderList,
  LibraryFile,
  LibraryFolder,
  LibraryHit,
  LibraryView,
} from '@netrobot/api';
import type { NetroBotDatabase } from '../product-data/database.js';
import { kinds, readable, writable } from '../documents/extract.js';
import { type Place, plain, within } from '../documents/places.js';
import { Shelf } from '../documents/shelf.js';

export interface DocumentsOptions {
  db: NetroBotDatabase;
  folder: DataFolder;
  scopes: Scopes;
  activity: ActivityLog;
  log: Log;
  gate: () => Gate;
  safety: () => Promise<Safety>;
  /** The main assistant, which gets the default library. */
  main: (workspaceId: Id) => Promise<Id | undefined>;
}

/** What the actions here are called in rules and in the history. */
export const librariesId = 'libraries';

const words: Record<string, string> = {
  search_documents: 'search documents',
  list_documents: 'list documents',
  read_document: 'read documents',
  save_document: 'save new documents',
  change_document: 'change documents',
};

/** What a rule about libraries says. */
export const libraryWords = (id: string, tool: string) =>
  id === librariesId ? (words[tool] ?? 'use libraries') : undefined;

/** Which library came with NetroBot, and which main assistant was given it. */
const option = 'defaultLibrary';
type Default = { id: Id; givenTo?: Id };
const defaultName = 'Default library';

const pageLength = 20_000;
const longestText = 200_000;
const mostListed = 200;
const mostHits = 8;
const longestPreview = 100_000;
/** How long an agent waits for documents that are still being read. */
const patience = 10_000;

const invalid = (message: string) => new PluginFailure('invalid', message);
const gone = (what: string) => new PluginFailure('not_found', `That ${what} does not exist.`);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface Shelved {
  id: Id;
  name: string;
  places: (Place & { name?: string })[];
  /** The one folder in it that an agent may use. Without it, the whole library. */
  folder?: string;
}

/** What an agent calls the part of a library that it may use. */
const partOf = ({ name, folder }: Shelved) => (folder ? `${name}/${folder}` : name);

const text = (description: string) => ({ type: 'string', description });
const fileAbout = 'The file, exactly as another of these tools shows it.';

type Name = 'search' | 'list' | 'read' | 'save' | 'change';
const names: Record<string, Name> = {
  search_documents: 'search',
  list_documents: 'list',
  read_document: 'read',
  save_document: 'save',
  change_document: 'change',
};

function toolInfos(granted: Shelved[]): ToolInfo[] {
  const libraries = granted.map(partOf);
  const list = libraries.map((name) => `"${name}"`).join(', ');
  const make = (
    name: string,
    description: string,
    properties: Record<string, Json>,
    required: string[],
  ): ToolInfo => ({
    name,
    description,
    input: { type: 'object', properties, required },
    effect: ['save', 'change'].includes(names[name]!) ? 'run' : 'read',
  });
  return [
    make(
      'search_documents',
      `Searches the user's documents in these libraries: ${list}. Use it whenever the answer may be in one. Say which file an answer came from.`,
      {
        words: text('Words that would be in the document.'),
        library: text('Only this library. Leave out for all of them.'),
      },
      ['words'],
    ),
    make(
      'list_documents',
      `Lists the files in the libraries: ${list}.`,
      {
        library: text('Only this library. Leave out for all of them.'),
        after: text('The last file of the page before, to get the next page.'),
      },
      [],
    ),
    make(
      'read_document',
      'Reads a file from a library. A long one comes in parts.',
      {
        file: text(fileAbout),
        from: { type: 'integer', description: 'Where to start, from "next" or a search.' },
      },
      ['file'],
    ),
    make(
      'save_document',
      `Saves a new text file in a library. The user is asked first.`,
      {
        file: text(
          `The library or one of its folders, then a name ending in ${writable.join(', ')}. Such as "${libraries[0]}/notes.md".`,
        ),
        text: text('Everything in the file.'),
      },
      ['file', 'text'],
    ),
    make(
      'change_document',
      `Changes one passage of a text file (${writable.join(', ')}). The user is asked first. Read the file before.`,
      {
        file: text(fileAbout),
        old: text('The passage to replace, word for word. It must be in the file only once.'),
        new: text('What to put in its place.'),
      },
      ['file', 'old', 'new'],
    ),
  ];
}

/** On Windows, Linux programs live beside it, and see its drives in another place. */
async function isWsl(): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  return /microsoft/i.test(await readFile('/proc/version', 'utf8').catch(() => ''));
}

/** A folder as a person writes it, or copies it from Windows. */
export function typedPath(typed: string, home = homedir(), platform = process.platform): string {
  const path = typed.trim().replace(/^"(.*)"$/, '$1');
  if (path === '~' || /^~[/\\]/.test(path))
    return (platform === 'win32' ? join : posix.join)(home, path.slice(1));
  if (platform === 'win32') return path;
  const inside = /^\\\\wsl(?:\$|\.localhost)\\[^\\]+(.*)$/i.exec(path);
  if (inside) return inside[1]!.replaceAll('\\', '/') || '/';
  const drive = /^([a-z]):(?:[\\/](.*))?$/i.exec(path);
  if (drive) {
    return posix.join('/mnt', drive[1]!.toLowerCase(), (drive[2] ?? '').replaceAll('\\', '/'));
  }
  return path;
}

/**
 * Libraries: documents the person adds, and folders on this computer, for the agents they choose.
 * The core offers the tools and does the work itself, so no plugin can widen what an agent sees.
 */
export class Documents {
  private readonly shelf: Shelf;
  private settingUp: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: DocumentsOptions) {
    const { root } = options.folder;
    this.shelf = new Shelf({ secret: root, index: join(root, 'library-index.db') });
  }

  stop(): Promise<void> {
    return this.shelf.stop();
  }

  // For the person.

  async list(scope: Scope): Promise<LibraryView[]> {
    const workspaceId = this.person(scope);
    await this.setUp(workspaceId);
    const grants = await this.grants(workspaceId);
    const usual = await getOption<Default>(this.options.db, workspaceId, option);
    return Promise.all(
      (await this.libraries(workspaceId)).map(async ({ id, name, places }) => {
        for (const place of places) void this.shelf.refresh(place);
        const own = places.find((place) => place.own)!;
        const { files } = await this.shelf.places.list(own);
        const problems = (place: Place) =>
          this.shelf.index
            .all(place.id)
            .flatMap(({ path, problem }) => (problem === null ? [] : [{ file: path, problem }]));
        const unread = problems(own);
        return {
          id,
          name,
          ...(id === usual?.id && { isDefault: true }),
          agentIds: grants.filter((row) => row.libraryId === id).map((row) => row.agentId),
          agentFolders: Object.fromEntries(
            grants
              .filter((row) => row.libraryId === id && row.folder !== '')
              .map((row) => [row.agentId, row.folder]),
          ),
          files: files
            .sort((a, b) => a.path.localeCompare(b.path))
            .map(({ path, size }) => {
              const problem = unread.find(({ file }) => file === path)?.problem;
              return { name: path, bytes: size, ...(problem !== undefined && { problem }) };
            }),
          folders: places
            .filter((place) => !place.own)
            .map((place) => ({
              id: place.id,
              name: place.name!,
              path: place.root,
              ...this.shelf.progress(place),
              unread: problems(place).slice(0, 20),
            })),
        };
      }),
    );
  }

  async create(scope: Scope, name: string): Promise<Id> {
    const workspaceId = this.person(scope);
    const id = await this.make(workspaceId, await this.free(workspaceId, name));
    await this.record(scope, `Made the library "${name.trim()}"`);
    return id;
  }

  async rename(scope: Scope, id: Id, name: string): Promise<void> {
    const workspaceId = this.person(scope);
    const before = await this.one(workspaceId, id);
    const to = await this.free(workspaceId, name, id);
    await this.options.db.updateTable('libraries').set({ name: to }).where('id', '=', id).execute();
    await this.record(scope, `Renamed the library "${before.name}" to "${to}"`);
  }

  /** The files added to it are deleted. Folders on the computer are left as they are. */
  async delete(scope: Scope, id: Id): Promise<void> {
    const workspaceId = this.person(scope);
    const { name, places } = await this.one(workspaceId, id);
    const { db } = this.options;
    await db.deleteFrom('libraryAgents').where('libraryId', '=', id).execute();
    await db.deleteFrom('libraryAgentFolders').where('libraryId', '=', id).execute();
    await db.deleteFrom('libraryFolders').where('libraryId', '=', id).execute();
    await db.deleteFrom('libraries').where('id', '=', id).execute();
    for (const place of places) await this.shelf.forget(place);
    await rm(this.home(id), { recursive: true, force: true });
    await this.record(scope, `Deleted the library "${name}"`);
  }

  /** Says which agents can use a library. One that could already keeps to its folder. */
  async give(scope: Scope, id: Id, agentIds: Id[]): Promise<void> {
    const before = await this.grants(this.person(scope));
    const folderOf = (agentId: Id) =>
      before.find((row) => row.libraryId === id && row.agentId === agentId)?.folder ?? '';
    const next = [...new Set(agentIds)].map((agentId): [Id, string] => [
      agentId,
      folderOf(agentId),
    ]);
    await this.set(scope, id, new Map(next));
  }

  private async set(scope: Scope, id: Id, next: Map<Id, string>): Promise<void> {
    const workspaceId = this.person(scope);
    const { name } = await this.one(workspaceId, id);
    await this.options.db.transaction().execute(async (db) => {
      await db.deleteFrom('libraryAgents').where('libraryId', '=', id).execute();
      await db.deleteFrom('libraryAgentFolders').where('libraryId', '=', id).execute();
      for (const [agentId, folder] of next) {
        await db
          .insertInto('libraryAgents')
          .values({ workspaceId, libraryId: id, agentId })
          .execute();
        if (folder === '') continue;
        await db
          .insertInto('libraryAgentFolders')
          .values({ workspaceId, libraryId: id, agentId, folder })
          .execute();
      }
    });
    await this.record(scope, `Changed which agents can use the library "${name}"`);
  }

  /**
   * Says which libraries an agent can use, and in which folder of each. An empty folder is the
   * whole library, and one that is left out stays as it is.
   */
  async giveAgent(
    scope: Scope,
    agentId: Id,
    libraryIds: Id[],
    folders: { [libraryId: Id]: string } = {},
  ): Promise<void> {
    const workspaceId = this.person(scope);
    const has = await this.grants(workspaceId);
    const changes: [Id, Map<Id, string>][] = [];
    for (const library of await this.libraries(workspaceId)) {
      const { id } = library;
      const next = new Map(
        has.filter((row) => row.libraryId === id).map((row) => [row.agentId, row.folder]),
      );
      const before = next.get(agentId);
      const wanted = libraryIds.includes(id)
        ? ((Object.hasOwn(folders, id) ? folders[id] : before) ?? '')
        : undefined;
      if (before === wanted) continue;
      if (wanted === undefined) next.delete(agentId);
      else {
        // It has to be there, spelled just so.
        if (wanted !== '') {
          const { place, path } = this.where(library, wanted);
          await this.shelf.places.folder(place, path);
        }
        next.set(agentId, wanted);
      }
      changes.push([id, next]);
    }
    for (const [id, next] of changes) await this.set(scope, id, next);
  }

  /** For an agent that is deleted. */
  async forgetAgent(workspaceId: Id, agentId: Id): Promise<void> {
    for (const table of ['libraryAgents', 'libraryAgentFolders'] as const) {
      await this.options.db
        .deleteFrom(table)
        .where((is) => is.and({ workspaceId, agentId }))
        .execute();
    }
  }

  /** Takes a file the person uploads. Gives the name it was kept under. */
  async add(
    scope: Scope,
    id: Id,
    given: string,
    content: AsyncIterable<Uint8Array>,
    folder = '',
  ): Promise<string> {
    const workspaceId = this.person(scope);
    const { name: library, places } = await this.one(workspaceId, id);
    const name = given.trim();
    if (!plain(name) || name.length > 200) throw invalid('That file name cannot be used.');
    if (!readable(name)) throw invalid(`NetroBot can read these: ${kinds.join(', ')}.`);
    const own = places.find((place) => place.own)!;
    const home = await this.shelf.places.folder(own, folder);
    const part = join(home, `.${randomUUID()}.part`);
    let kept: string;
    try {
      const file = await open(part, 'wx', 0o600);
      try {
        for await (const bytes of content) await file.write(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      const taken = (await readdir(home)).map((item) => item.toLowerCase());
      const { name: stem, ext } = parse(name);
      kept = name;
      for (let n = 2; taken.includes(kept.toLowerCase()); n++) kept = `${stem} (${n})${ext}`;
      await rename(part, join(home, kept));
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
    void this.shelf.changed(own);
    await this.record(scope, `Added "${kept}" to the library "${library}"`);
    return kept;
  }

  /** What is in one folder of a library, and the folders on the way to it. */
  async look(scope: Scope, id: Id, path: string): Promise<LibraryFolder> {
    const library = await this.one(this.person(scope), id);
    const { place, path: inner } = this.where(library, path);
    void this.shelf.refresh(place);
    const own = library.places.find((one) => one.own)!;
    const linked = library.places.filter((one) => !one.own);
    const names = (all: string[]) => all.sort((a, b) => a.localeCompare(b));
    const rootFolders = async () => {
      const { folders } = await this.shelf.places.look(own, '');
      return [...names(folders), ...names(linked.map(({ name }) => name!))];
    };
    const levels = [{ path: '', folders: await rootFolders() }];
    const parts = path === '' ? [] : path.split('/');
    for (let to = 1; to <= parts.length; to++) {
      const at = parts.slice(0, to).join('/');
      const one = this.where(library, at);
      const { folders } = await this.shelf.places.look(one.place, one.path);
      levels.push({ path: at, folders: names(folders) });
    }
    const { files, others } = await this.shelf.places.look(place, inner);
    const start = inner === '' ? '' : `${inner}/`;
    const known = new Map(this.shelf.index.all(place.id).map((file) => [file.path, file]));
    return {
      levels,
      linked: linked.map((one) => ({
        id: one.id,
        name: one.name!,
        path: one.root,
        ...this.shelf.progress(one),
      })),
      isOwn: place.own,
      others,
      files: files
        .map(({ path: name, size, modified }): LibraryFile => {
          const file = known.get(start + name);
          const isRead = file?.size === size && file.modified === modified;
          return {
            name,
            path: path === '' ? name : `${path}/${name}`,
            bytes: size,
            changed: new Date(modified).toISOString(),
            isRead,
            ...(isRead && file.problem !== null && { problem: file.problem }),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /** The words in a file, as an agent gets them. */
  async preview(scope: Scope, id: Id, file: string) {
    const { place, path } = this.where(await this.one(this.person(scope), id), file);
    if (!readable(path)) throw invalid(`NetroBot can read these: ${kinds.join(', ')}.`);
    const { text, cut, problem } = await this.shelf.text(place, path);
    return {
      text: text.slice(0, longestPreview),
      isCut: cut || text.length > longestPreview,
      ...(problem !== undefined && { problem }),
    };
  }

  /** What an agent would find in this library. */
  async try(scope: Scope, id: Id, words: string): Promise<LibraryHit[]> {
    const library = await this.one(this.person(scope), id);
    await this.ready([library]);
    return this.shelf.index.search(library.places, words, mostHits).map(({ place, path, part }) => {
      const { name } = library.places.find((one) => one.id === place)!;
      return { path: name === undefined ? path : `${name}/${path}`, part };
    });
  }

  /** Makes a folder among the files that were added. */
  async addFolder(scope: Scope, id: Id, path: string): Promise<void> {
    const library = await this.one(this.person(scope), id);
    const parts = path.split('/');
    if (!parts.every((name) => plain(name) && name.trim() === name && name.length <= 100)) {
      throw invalid('Give it a short name without a slash or a dot at the start.');
    }
    if (parts.length === 1 && library.places.some(({ name }) => name && same(name, path))) {
      throw invalid('There is already something with that name.');
    }
    const { place, path: inner } = this.where(library, path);
    if (!place.own) throw invalid('Folders on your computer are not changed here.');
    await this.shelf.places.makeFolder(place, inner);
    await this.record(scope, `Made the folder "${path}" in the library "${library.name}"`);
  }

  /** Deletes a folder among the files that were added, with what is in it. */
  async removeFolder(scope: Scope, id: Id, path: string): Promise<void> {
    const library = await this.one(this.person(scope), id);
    const { place, path: inner } = this.where(library, path);
    if (!place.own) throw invalid('Folders on your computer are not changed here.');
    await this.shelf.places.removeFolder(place, inner);
    void this.shelf.changed(place);
    await this.record(scope, `Deleted the folder "${path}" from the library "${library.name}"`);
  }

  async download(scope: Scope, id: Id, file: string): Promise<Uint8Array> {
    const { place, path } = this.where(await this.one(this.person(scope), id), file);
    if (!readable(path)) throw gone('file');
    const { bytes } = await this.shelf.places.read(place, path);
    if (!bytes) throw invalid('That file is too large.');
    return bytes;
  }

  async remove(scope: Scope, id: Id, name: string): Promise<void> {
    const { name: library, places } = await this.one(this.person(scope), id);
    const own = places.find((place) => place.own)!;
    const { files } = await this.shelf.places.list(own);
    if (!files.some(({ path }) => path === name)) throw gone('file');
    await rm(join(this.home(id), name), { force: true });
    void this.shelf.changed(own);
    await this.record(scope, `Deleted "${name}" from the library "${library}"`);
  }

  /** Links a folder on this computer. Nothing in it is moved or copied elsewhere. */
  async link(scope: Scope, id: Id, typed: string): Promise<void> {
    const workspaceId = this.person(scope);
    const { name: library, places } = await this.one(workspaceId, id);
    const path = await this.folder(typed);
    if (path === parse(path).root) throw invalid('That is the whole disk. Choose a folder in it.');
    if (process.platform === 'linux' && /^\/(proc|sys|dev)(\/|$)/.test(path)) {
      throw invalid('That folder belongs to the system. Choose another.');
    }
    if (await within(path, this.options.folder.root)) {
      throw invalid('That is where NetroBot keeps its own data. Choose another folder.');
    }
    if (places.some(({ root }) => root === path)) {
      throw invalid('That folder is in this library already.');
    }
    const own = places.find((place) => place.own)!;
    const taken = [
      ...places.flatMap((place) => place.name ?? []),
      ...(await this.shelf.places.look(own, '')).folders,
    ];
    const base = basename(path).replace(/[/\\]/g, ' ');
    let name = base;
    for (let n = 2; taken.some((item) => same(item, name)); n++) name = `${base} (${n})`;
    await this.options.db
      .insertInto('libraryFolders')
      .values({ workspaceId, id: randomUUID(), libraryId: id, name, path })
      .execute();
    await this.record(scope, `Added the folder ${path} to the library "${library}"`);
  }

  async unlink(scope: Scope, id: Id, folderId: Id): Promise<void> {
    const { name, places } = await this.one(this.person(scope), id);
    const place = places.find((item) => !item.own && item.id === folderId);
    if (!place) throw gone('folder');
    await this.options.db.deleteFrom('libraryFolders').where('id', '=', folderId).execute();
    await this.shelf.forget(place);
    await this.record(scope, `Took the folder ${place.root} out of the library "${name}"`);
  }

  /** The folders in a folder, for the person to choose one. */
  async browse(scope: Scope, typed = '~'): Promise<FolderList> {
    this.person(scope);
    const path = await this.folder(typed);
    const entries = await readdir(path, { withFileTypes: true }).catch(() => {
      throw new PluginFailure('not_allowed', 'NetroBot may not open that folder.');
    });
    const starts = [{ name: 'Home', path: homedir() }];
    if (await isWsl()) {
      for (const drive of await readdir('/mnt').catch(() => [])) {
        if (!/^[a-z]$/.test(drive)) continue;
        const users = join('/mnt', drive, 'Users');
        const found = await stat(users).catch(() => undefined);
        if (found) starts.push({ name: 'Windows users', path: users });
        starts.push({ name: `Drive ${drive.toUpperCase()}`, path: join('/mnt', drive) });
      }
    }
    return {
      path,
      ...(dirname(path) !== path && { up: dirname(path) }),
      folders: entries
        .filter((entry) => entry.isDirectory() && plain(entry.name))
        .map(({ name }) => ({ name, path: join(path, name) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      starts,
    };
  }

  /** The names of libraries, for the words of a rule. */
  async names({ workspaceId }: Scope, ids: Id[]): Promise<string[]> {
    const all = await this.libraries(workspaceId);
    return ids.map((id) => all.find((library) => library.id === id)?.name ?? 'a deleted library');
  }

  // For agents.

  /** An agent's own gateways, with the tools for its libraries beside them. */
  beside(gateways: Gateways): Gateways {
    const has = async (scope: Scope) =>
      (await this.granted(scope).catch((error: unknown) => {
        this.options.log('error', 'core', 'Could not open the libraries', {
          reason: toFailure(error).message,
        });
        return [];
      })) as Shelved[];
    return {
      ...gateways,
      toolsFor: async (scope) => {
        const others = await gateways.toolsFor(scope);
        const granted = await has(scope);
        if (granted.length === 0) return others;
        const own = await this.allowed(scope, toolInfos(granted));
        return [...own, ...others.filter(({ name }) => !Object.hasOwn(names, name))];
      },
      call: async (scope, call) => {
        if (!Object.hasOwn(names, call.tool) || (await has(scope)).length === 0) {
          return gateways.call(scope, call);
        }
        return this.call(scope, call);
      },
    };
  }

  /** Without those a rule never allows. */
  private async allowed(scope: Scope, tools: ToolInfo[]): Promise<ToolInfo[]> {
    const safety = await this.options.safety();
    const shown: ToolInfo[] = [];
    for (const tool of tools) {
      const action = { name: `${librariesId}.${tool.name}`, effect: tool.effect!, targets: {} };
      if ((await safety.preview(scope, action)) !== 'deny') shown.push(tool);
    }
    return shown;
  }

  async call(scope: Scope, { id: callId, tool, input }: ToolCall): Promise<Json> {
    const kind = Object.hasOwn(names, tool) ? names[tool] : undefined;
    const granted = await this.granted(scope);
    const given = (typeof input === 'object' && input !== null ? input : {}) as Record<
      string,
      unknown
    >;
    const word = (name: string) => {
      const value = given[name];
      if (typeof value !== 'string' || value.trim() === '') throw invalid(`Give "${name}".`);
      return value;
    };
    const chosen = () => {
      if (typeof given['library'] !== 'string' || given['library'].trim() === '') return granted;
      return [this.library(granted, given['library'])];
    };
    const act = (
      summary: string,
      used: Shelved[],
      details: Record<string, Json>,
      run: (details: Json) => Promise<Json>,
    ) =>
      this.options.gate().act(
        librariesId,
        scope,
        callId,
        {
          name: `${librariesId}.${tool}`,
          effect: kind === 'save' || kind === 'change' ? 'run' : 'read',
          summary,
          details,
          targets: { library: used.map(({ id }) => id).sort() },
        },
        run,
      );

    switch (kind) {
      case 'search': {
        const [words, used] = [word('words'), chosen()];
        return act(`Search documents for "${words.slice(0, 100)}"`, used, { words }, () =>
          this.search(used, words),
        );
      }
      case 'list': {
        const used = chosen();
        const after = typeof given['after'] === 'string' ? given['after'] : '';
        return act('List documents', used, { after }, () => this.page(used, after));
      }
      case 'read': {
        const file = word('file');
        const { library } = this.find(granted, file);
        const from = Math.max(0, Math.floor(Number(given['from'] ?? 0)) || 0);
        return act(`Read "${file}"`, [library], { file, from }, () =>
          this.read(granted, file, from),
        );
      }
      case 'save': {
        const file = word('file');
        const details = { file, text: word('text') };
        const { library, place } = await this.toWrite(granted, file, details.text);
        const where = place.own ? '' : `, in the folder ${place.root}`;
        return act(`Save the new file "${file}"${where}`, [library], details, async (final) => {
          // The person may have changed it. It is checked again, and may still go only here.
          const { file, text } = fields(final, ['file', 'text']);
          const { place, path } = await this.toWrite(await this.granted(scope), file!, text!);
          await this.shelf.places.create(place, path, text!);
          void this.shelf.changed(place);
          return { saved: file! };
        });
      }
      case 'change': {
        const file = word('file');
        const details = { file, old: word('old'), new: String(given['new'] ?? '') };
        const { library, place } = await this.toWrite(granted, file, details.new);
        const where = place.own ? '' : `, in the folder ${place.root}`;
        return act(`Change the file "${file}"${where}`, [library], details, async (final) => {
          const { file, old, new: text } = fields(final, ['file', 'old', 'new']);
          const { place, path } = await this.toWrite(await this.granted(scope), file!, text!);
          await this.shelf.places.replace(place, path, (before) => {
            const parts = before.split(old!);
            if (old === '' || parts.length !== 2) {
              throw invalid(
                parts.length < 2
                  ? 'The old passage is not in the file. Read it again.'
                  : 'The old passage is in the file more than once. Give a longer one.',
              );
            }
            return parts.join(text!);
          });
          void this.shelf.changed(place);
          return { changed: file! };
        });
      }
      default:
        throw gone('tool');
    }
  }

  /** Where a file that another service made would go, for an agent. Throws if it may not. */
  async target(scope: Scope, file: string, kind: string): Promise<{ libraryId: Id }> {
    const { library } = await this.toWrite(await this.granted(scope), file, '', [kind]);
    return { libraryId: library.id };
  }

  /** Saves that file. The caller has asked the gate. */
  async put(scope: Scope, file: string, kind: string, bytes: Uint8Array): Promise<void> {
    const { place, path } = await this.toWrite(await this.granted(scope), file, '', [kind]);
    await this.shelf.places.create(place, path, bytes);
    void this.shelf.changed(place);
  }

  private async search(used: Shelved[], words: string): Promise<Json> {
    const reading = await this.ready(used);
    const only = used.flatMap((library) => {
      if (!library.folder) return library.places.map(({ id }) => ({ id }));
      const { place, path } = this.where(library, library.folder);
      return [{ id: place.id, folder: path }];
    });
    const hits = this.shelf.index.search(only, words, mostHits);
    return {
      found: hits.map(({ place, path, part, from }) => {
        const library = used.find((item) => item.places.some(({ id }) => id === place))!;
        return { file: this.shown(library, place, path), from, part };
      }),
      ...reading,
    };
  }

  private async page(used: Shelved[], after: string): Promise<Json> {
    const reading = await this.ready(used);
    const files = used
      .flatMap((library) =>
        library.places.flatMap(({ id }) =>
          this.shelf.index
            .all(id)
            .map(({ path, problem }) => ({
              file: this.shown(library, id, path),
              ...(problem !== null && { cannotBeRead: problem }),
            }))
            .filter(({ file }) => isIn(library, file)),
        ),
      )
      .sort((a, b) => (a.file < b.file ? -1 : 1))
      .filter(({ file }) => file > after);
    const more = files.length > mostListed;
    return {
      files: files.slice(0, mostListed),
      ...(more && { more: `Give "after" as "${files[mostListed - 1]!.file}" for the rest.` }),
      ...reading,
    };
  }

  private async read(granted: Shelved[], file: string, from: number): Promise<Json> {
    const { place, path } = this.find(granted, file);
    if (!readable(path)) throw invalid(`NetroBot can read these: ${kinds.join(', ')}.`);
    const { text, cut, problem } = await this.shelf.text(place, path);
    if (problem !== undefined) throw invalid(`This file cannot be read. ${problem}`);
    const to = from + pageLength;
    return {
      file,
      text: text.slice(from, to),
      ...(to < text.length && { next: to, length: text.length }),
      ...(cut && { note: 'The file is longer than NetroBot reads. The end is missing.' }),
    };
  }

  /** Waits a while for new and changed documents. Says so if some are not read yet. */
  private async ready(used: Shelved[]): Promise<Record<string, Json>> {
    const places = used.flatMap((library) => library.places);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(places.map((place) => this.shelf.refresh(place))),
      new Promise((done) => (timer = setTimeout(done, patience))),
    ]);
    clearTimeout(timer);
    const states = places.map((place) => this.shelf.progress(place));
    const left = states.reduce((sum, state) => sum + state.left, 0);
    const problems = states.flatMap(({ problem }) => problem ?? []);
    return {
      ...(left > 0 && { note: `${left} files are still being read, so some may be missing.` }),
      ...(problems.length > 0 && { problems }),
    };
  }

  private shown(library: Shelved, placeId: Id, path: string): string {
    const { name } = library.places.find(({ id }) => id === placeId)!;
    return [library.name, ...(name === undefined ? [] : [name]), path].join('/');
  }

  private library(granted: Shelved[], name: string): Shelved {
    const found = granted.find((library) => same(library.name, name.trim()));
    if (found) return found;
    // Says only what this agent has, so that it learns nothing of the others.
    const all = granted.map((library) => `"${library.name}"`).join(', ');
    throw new PluginFailure('not_found', `You have no library called that. You have: ${all}.`);
  }

  /** Turns what an agent calls a file into where it is. */
  private find(granted: Shelved[], file: string) {
    const [name, ...rest] = file.trim().split('/');
    const library = this.library(granted, name!);
    const { place, path } = this.where(library, rest.join('/'));
    if (path === '') throw invalid('Give the whole name of the file.');
    if (!isIn(library, `${library.name}/${rest.join('/')}`)) {
      throw new PluginFailure('not_allowed', `You may only use the files in "${partOf(library)}".`);
    }
    return { library, place, path };
  }

  /** Which of its places a path in a library is in. A linked folder is known by its name. */
  private where(
    library: Shelved,
    path: string,
  ): { place: Shelved['places'][number]; path: string } {
    const [first, ...rest] = path.split('/');
    const linked = library.places.find(({ name }) => name !== undefined && same(name, first!));
    if (linked) return { place: linked, path: rest.join('/') };
    return { place: library.places.find(({ own }) => own)!, path };
  }

  private async toWrite(granted: Shelved[], file: string, text: string, kinds = writable) {
    const found = this.find(granted, file);
    if (!kinds.includes(extname(found.path).toLowerCase())) {
      throw invalid(`Only these can be saved: ${kinds.join(', ')}.`);
    }
    if (text.length > longestText) throw invalid('That is too long for one file.');
    const parts = found.path.split('/');
    // Agents write only in folders that are there. Among the added files that is known at once.
    const isThere = async () =>
      !found.place.own ||
      this.shelf.places.folder(found.place, parts.slice(0, -1).join('/')).then(
        () => true,
        () => false,
      );
    if (!parts.every(plain) || !(await isThere())) {
      const { folder } = found.library;
      if (folder) throw invalid(`Save it as "${partOf(found.library)}/name.md".`);
      const folders = found.library.places.flatMap(({ name }) => name ?? []);
      throw invalid(
        folders.length > 0
          ? `Save it as "${found.library.name}/name.md", or in one of its folders: ${folders.join(', ')}.`
          : `Save it as "${found.library.name}/name.md".`,
      );
    }
    return found;
  }

  /** The libraries this agent may use, looked up each time so that a change counts at once. */
  private async granted(scope: Scope): Promise<Shelved[]> {
    const { workspaceId, agentId } = this.options.scopes.check(scope);
    if (agentId === undefined) return [];
    await this.setUp(workspaceId);
    const mine = (await this.grants(workspaceId)).filter((row) => row.agentId === agentId);
    return (await this.libraries(workspaceId)).flatMap((library) => {
      const row = mine.find(({ libraryId }) => libraryId === library.id);
      if (!row) return [];
      return [{ ...library, ...(row.folder !== '' && { folder: row.folder }) }];
    });
  }

  // Shared by both.

  /** Which agent may use which library, and in which folder of it. An empty one is all of it. */
  private async grants(workspaceId: Id) {
    const rows = await this.options.db
      .selectFrom('libraryAgents')
      .leftJoin('libraryAgentFolders', (join) =>
        join
          .onRef('libraryAgentFolders.workspaceId', '=', 'libraryAgents.workspaceId')
          .onRef('libraryAgentFolders.libraryId', '=', 'libraryAgents.libraryId')
          .onRef('libraryAgentFolders.agentId', '=', 'libraryAgents.agentId'),
      )
      .select(['libraryAgents.libraryId', 'libraryAgents.agentId', 'libraryAgentFolders.folder'])
      .where('libraryAgents.workspaceId', '=', workspaceId)
      .execute();
    return rows.map(({ folder, ...row }) => ({ ...row, folder: folder ?? '' }));
  }

  private async libraries(workspaceId: Id): Promise<Shelved[]> {
    const { db } = this.options;
    const folders = await db
      .selectFrom('libraryFolders')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .orderBy('name')
      .execute();
    const rows = await db
      .selectFrom('libraries')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .orderBy('at')
      .execute();
    return Promise.all(
      rows.map(async ({ id, name }) => {
        // Missing if a backup had no files in it.
        await mkdir(this.home(id), { recursive: true, mode: 0o700 });
        const root = await realpath(this.home(id));
        return {
          id,
          name,
          places: [
            { id, root, own: true },
            ...folders
              .filter(({ libraryId }) => libraryId === id)
              .map((folder) => ({
                id: folder.id,
                name: folder.name,
                root: folder.path,
                own: false,
              })),
          ],
        };
      }),
    );
  }

  private async one(workspaceId: Id, id: Id): Promise<Shelved> {
    const found = (await this.libraries(workspaceId)).find((library) => library.id === id);
    if (!found) throw gone('library');
    return found;
  }

  private home(id: Id): string {
    return join(this.options.folder.libraries, id);
  }

  private async make(workspaceId: Id, name: string): Promise<Id> {
    const id = randomUUID();
    await this.options.db
      .insertInto('libraries')
      .values({ workspaceId, id, name, at: new Date().toISOString() })
      .execute();
    return id;
  }

  /** A name that no other library has, and that can be the first part of a file's. */
  private async free(workspaceId: Id, given: string, id?: Id): Promise<string> {
    const name = given.trim();
    if (!plain(name) || name.length > 60) {
      throw invalid('Give it a short name without a slash or a dot at the start.');
    }
    const others = (await this.libraries(workspaceId)).filter((library) => library.id !== id);
    if (others.some((library) => same(library.name, name))) {
      throw invalid('There is already a library with that name.');
    }
    return name;
  }

  /** Makes the default library once, and gives it once to each main assistant there is. */
  setUp(workspaceId: Id): Promise<void> {
    const work = this.settingUp.then(async () => {
      const { db } = this.options;
      const main = await this.options.main(workspaceId);
      let known = await getOption<Default>(db, workspaceId, option);
      if (known && (main === undefined || known.givenTo === main)) return;
      if (!known) {
        const before = (await this.libraries(workspaceId)).find(({ name }) =>
          same(name, defaultName),
        );
        known = { id: before?.id ?? (await this.make(workspaceId, defaultName)) };
      }
      const { id } = known;
      const there = (await this.libraries(workspaceId)).some((library) => library.id === id);
      if (main !== undefined && there) {
        await db
          .insertInto('libraryAgents')
          .values({ workspaceId, libraryId: id, agentId: main })
          .onConflict((conflict) => conflict.doNothing())
          .execute();
      }
      await setOption(db, workspaceId, option, {
        id,
        ...(main !== undefined && { givenTo: main }),
      });
    });
    this.settingUp = work.catch(() => undefined);
    return work;
  }

  /** The real path of a folder the person names. */
  private async folder(typed: string): Promise<string> {
    const path = typedPath(typed);
    if (!isAbsolute(path)) throw invalid('Give the whole path of the folder.');
    const real = await realpath(path).catch(() => undefined);
    const found = await stat(path).catch(() => undefined);
    if (!real || !found?.isDirectory()) {
      throw new PluginFailure('not_found', 'There is no such folder on this computer.');
    }
    return real;
  }

  private record(scope: Scope, summary: string) {
    const { userId } = this.options.scopes.check(scope);
    return this.options.activity.add(scope, {
      by: { type: 'user', id: userId! },
      action: 'library.changed',
      summary,
      result: 'done',
      decidedBy: { userId: userId! },
    });
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can change your libraries.');
    }
    return workspaceId;
  }
}

/** Whether a file is in the part of a library that an agent may use. */
const isIn = (library: Shelved, file: string) =>
  !library.folder || file.slice(library.name.length + 1).startsWith(`${library.folder}/`);

/** The parts of an action, which the person may have edited. */
function fields(details: Json, wanted: string[]): Record<string, string> {
  const given = (typeof details === 'object' && details !== null ? details : {}) as object;
  for (const name of wanted) {
    if (typeof (given as Record<string, unknown>)[name] !== 'string') {
      throw invalid(`"${name}" must be text.`);
    }
  }
  return given as Record<string, string>;
}
