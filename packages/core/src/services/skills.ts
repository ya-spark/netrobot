import {
  type Draft,
  type Id,
  PluginFailure,
  type Scope,
  type Skill,
  type SkillPreview,
} from '@netrobot/contracts';
import { fetchPublic, type Fetched } from '@netrobot/plugin-sdk/web';
import { unzipSync } from 'fflate';
import { parse } from 'yaml';
import type { Plugins } from '../plugins.js';
import type { Scopes } from './scopes.js';

export interface SkillsOptions {
  scopes: Scopes;
  plugins: () => Plugins;
  /** How a link is fetched. */
  fetch?: (url: string) => Promise<Fetched>;
}

export const largestZip = 5 * 1024 * 1024;
const largestText = 200_000;
const mostFiles = 100;

/** Characters that take no room on screen, or change the order of those that do. */
export const hidden =
  /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const scripts = /\.(sh|bash|zsh|ps1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|exe|bin)$/i;

const bad = (message: string) => new PluginFailure('invalid', message);

/** Shows what cannot be seen. */
export const shown = (text: string) =>
  text.replace(hidden, (found) => {
    const code = found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    return `[U+${code}]`;
  });

function textOf(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The files of a ZIP, none of which may leave its own folder. */
export function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  let total = 0;
  let count = 0;
  let found: Record<string, Uint8Array>;
  try {
    found = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (name.endsWith('/')) return false;
        const parts = name.split('/');
        if (name.includes('\\') || parts.some((part) => part === '..' || part === '')) {
          throw bad('This ZIP tries to put files outside its own folder, so it was refused.');
        }
        total += originalSize;
        if (++count > 2000 || total > 4 * largestZip) throw bad('This ZIP is too large.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof PluginFailure) throw error;
    throw bad('That ZIP could not be opened.');
  }
  return new Map(Object.entries(found));
}

/** The folder with the SKILL.md nearest the top, and everything in it. */
export function folderWith(
  files: Map<string, Uint8Array>,
  wanted: string,
  under = '',
): Map<string, Uint8Array> {
  const depth = (path: string) => path.split('/').length;
  const [main] = [...files.keys()]
    .filter((path) => path.startsWith(under))
    .filter((path) => path.split('/').at(-1)!.toLowerCase() === wanted.toLowerCase())
    .sort((a, b) => depth(a) - depth(b));
  if (main === undefined) {
    const what =
      wanted === 'SKILL.md' ? 'a skill' : wanted === 'AGENT.md' ? 'an agent' : 'a plugin';
    throw bad(`There is no ${wanted} file in this, so it is not ${what}.`);
  }
  const folder = main.slice(0, main.lastIndexOf('/') + 1);
  return new Map(
    [...files]
      .filter(([path]) => path.startsWith(folder))
      .map(([path, bytes]) => [path.slice(folder.length), bytes]),
  );
}

/** What is at the top of a SKILL.md, between two lines of dashes. */
export function about(text: string): Record<string, unknown> {
  const found = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  try {
    const value: unknown = found ? parse(found[1]!) : undefined;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function needs(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return [];
  const { requires } = value as { requires?: Record<string, unknown> };
  if (typeof requires !== 'object' || requires === null) return [];
  return Object.values(requires)
    .flat()
    .filter((item) => typeof item === 'string');
}

/** Turns the files of a skill into what a person reads before adding it. */
export function preview(files: Map<string, Uint8Array>): SkillPreview {
  const main = [...files.keys()].find((path) => path.toLowerCase() === 'skill.md')!;
  const text = textOf(files.get(main)!);
  if (text === undefined || text.length > largestText) throw bad('SKILL.md must be a text file.');
  if (files.size > mostFiles) throw bad('This skill has too many files.');
  const top = about(text);
  const name = typeof top.name === 'string' ? top.name.trim().slice(0, 100) : '';
  if (name === '') throw bad('SKILL.md does not give the skill a name.');

  const others: SkillPreview['files'] = [];
  let kept = text.length;
  for (const [path, bytes] of files) {
    if (path === main) continue;
    let content = textOf(bytes);
    if (content !== undefined && (kept += content.length) > 2 * largestText) content = undefined;
    others.push({ path, ...(content !== undefined && { text: content }) });
  }

  const warnings: string[] = [];
  if (others.some(({ path }) => scripts.test(path))) {
    warnings.push('It has scripts. NetroBot never runs them, so parts of it may not work.');
  }
  const everything = [text, ...others.map((file) => file.text ?? '')].join('\n');
  if (everything.match(hidden)) {
    warnings.push('It has hidden characters. They are shown below as [U+…].');
  }
  const metadata = top.metadata as Record<string, unknown> | undefined;
  const wanted = [...needs(top), ...needs(metadata?.openclaw)];
  if (wanted.length > 0) {
    warnings.push(`It says it needs ${wanted.join(', ')}, which NetroBot may not provide.`);
  }
  const author = top.author ?? metadata?.author;
  return {
    name,
    description: typeof top.description === 'string' ? top.description.slice(0, 500) : '',
    ...(typeof author === 'string' && { author }),
    text,
    files: others,
    warnings,
    shown: [shown(text), ...others.map((file) => file.text && shown(file.text))].map(
      (item) => item ?? '',
    ),
  };
}

/** Skills: instructions a person has read and chosen to give to agents. */
export class Skills {
  constructor(private readonly options: SkillsOptions) {}

  /** Reads a SKILL.md or a ZIP. Nothing is saved. */
  async fromFile(scope: Scope, name: string, bytes: Uint8Array): Promise<SkillPreview> {
    this.person(scope);
    if (bytes.length > largestZip) throw bad('That file is too large.');
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      return this.against(scope, preview(folderWith(unzip(bytes), 'SKILL.md')));
    }
    if (!/\.(md|markdown|txt)$/i.test(name)) throw bad('Choose a SKILL.md file or a ZIP.');
    return this.against(scope, preview(new Map([['SKILL.md', bytes]])));
  }

  /** Reads a link to a SKILL.md, a ZIP, or a folder on GitHub. Nothing is saved. */
  async fromLink(scope: Scope, link: string): Promise<SkillPreview> {
    this.person(scope);
    const files = await filesAt(link, 'SKILL.md', this.options.fetch);
    return this.against(scope, preview(files));
  }

  /** Keeps what the person has read, and gives it to the agents they chose. */
  async add(
    scope: Scope,
    skill: Pick<Skill, 'name' | 'description' | 'text' | 'files'> & { id?: Id },
    agentIds: Id[],
    madeBy: 'person' | 'community' = 'person',
  ): Promise<Id> {
    this.person(scope);
    const agents = await this.options.plugins().use('agents');
    const { name, description, text, files, id } = skill;
    if (name.trim() === '' || text.trim() === '') throw bad('A skill needs a name and its text.');
    const draft: Draft<Skill> = { name: name.trim(), description, text, files, madeBy };
    if (id !== undefined) draft.id = id;
    const saved = await agents.saveSkill(scope, draft);
    for (const agent of await agents.list(scope)) {
      const has = agent.skillIds.includes(saved.id);
      const wanted = agentIds.includes(agent.id);
      if (has === wanted) continue;
      const skillIds = wanted
        ? [...agent.skillIds, saved.id]
        : agent.skillIds.filter((item) => item !== saved.id);
      await agents.update(scope, agent.id, { skillIds });
    }
    return saved.id;
  }

  async delete(scope: Scope, id: Id): Promise<void> {
    this.person(scope);
    const agents = await this.options.plugins().use('agents');
    for (const agent of await agents.list(scope)) {
      if (!agent.skillIds.includes(id)) continue;
      const skillIds = agent.skillIds.filter((item) => item !== id);
      await agents.update(scope, agent.id, { skillIds });
    }
    await agents.deleteSkill(scope, id);
  }

  /** A skill with the same name is replaced, so the person sees what it was before. */
  private async against(scope: Scope, read: SkillPreview): Promise<SkillPreview> {
    const agents = await this.options.plugins().use('agents');
    const before = (await agents.skills(scope)).find(({ name }) => name === read.name);
    return before ? { ...read, replaces: { id: before.id, shown: shown(before.text) } } : read;
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can add or change skills.');
    }
  }
}

/** The folder behind a link: to one file, a ZIP, or a folder on GitHub. */
export async function filesAt(
  link: string,
  wanted: string,
  fetch: (url: string) => Promise<Fetched> = (url) => fetchPublic(url, { largest: largestZip }),
): Promise<Map<string, Uint8Array>> {
  const folder =
    /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(tree|blob)\/([^/]+)(\/.*?)?)?\/?$/.exec(
      link.trim(),
    );
  let address = link.trim();
  let under = '';
  if (folder) {
    const [, owner, repo, kind, ref = 'HEAD', path = ''] = folder;
    if (kind === 'blob') {
      address = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}${path}`;
    } else {
      address = `https://codeload.github.com/${owner}/${repo}/zip/${ref}`;
      under = path.slice(1);
    }
  }
  let got: Fetched;
  try {
    got = await fetch(address);
  } catch (error) {
    throw bad((error as Error).message);
  }
  if (got.cut) throw bad('What the link points to is too large.');
  if (got.body[0] === 0x50 && got.body[1] === 0x4b) {
    let files = unzip(got.body);
    // GitHub puts everything inside one folder named after the repository.
    if (folder) {
      files = new Map([...files].map(([path, bytes]) => [path.replace(/^[^/]+\//, ''), bytes]));
    }
    return folderWith(files, wanted, under && `${under}/`);
  }
  if (/html/.test(got.type)) throw bad('That link is a web page, not a file that can be added.');
  return new Map([[wanted, got.body]]);
}
