import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { type Id, PluginFailure, type Scope, type Skill } from '@netro-runtime/contracts';
import {
  about,
  filesAt,
  folderWith,
  hidden,
  type PluginPackage,
  type Plugins,
  preview,
  type Scopes,
  shown,
  unzip,
} from '@netro-runtime/core';
import type { AgentPack, AgentSetting, CatalogueEntry } from '@netrobot/api';
import { strToU8, zipSync } from 'fflate';
import { stringify } from 'yaml';
import type { Scheduler } from './scheduler.js';
import { withSkills } from './skill-text.js';

export interface PacksOptions {
  scopes: Scopes;
  packages: PluginPackage[];
  plugins: () => Plugins;
  scheduler: Scheduler;
  /** Where the agents that come with NetroBot are. */
  community: string;
}

const bad = (message: string) => new PluginFailure('invalid', message);
const text = (value: unknown, most: number) =>
  typeof value === 'string' ? value.trim().slice(0, most) : '';

/** What an agent asks the person, as far as it is well written. */
function settings(given: unknown): AgentSetting[] {
  if (!Array.isArray(given)) return [];
  return given.slice(0, 12).flatMap((one: unknown): AgentSetting[] => {
    const { id, label, type, options, help, value } = (one ?? {}) as Record<string, unknown>;
    const [name, shown, more] = [text(id, 40), text(label, 60), text(help, 200)];
    if (name === '' || shown === '') return [];
    const choices = Array.isArray(options)
      ? options.map((option) => text(String(option), 60)).filter(Boolean)
      : [];
    const isChoice = type === 'choice' && choices.length > 0;
    const first = text(typeof value === 'number' ? String(value) : value, 200);
    return [
      {
        id: name,
        label: shown,
        type: isChoice ? 'choice' : type === 'number' ? 'number' : 'text',
        ...(isChoice && { options: choices.slice(0, 20) }),
        ...(more && { help: more }),
        ...(first && { value: first }),
      },
    ];
  });
}

/**
 * An agent as a folder of plain text, to share. It holds no code, no keys, no memory, no chats
 * and no permissions.
 */
export class Packs {
  constructor(private readonly options: PacksOptions) {}

  async fromFile(scope: Scope, name: string, bytes: Uint8Array): Promise<AgentPack> {
    this.person(scope);
    if (bytes.length > 5 * 1024 * 1024) throw bad('That file is too large.');
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      return this.read(folderWith(unzip(bytes), 'AGENT.md'));
    }
    if (!/\.(md|markdown|txt)$/i.test(name)) throw bad('Choose an AGENT.md file or a ZIP.');
    return this.read(new Map([['AGENT.md', bytes]]));
  }

  async fromLink(scope: Scope, link: string): Promise<AgentPack> {
    this.person(scope);
    return this.read(await filesAt(link, 'AGENT.md'));
  }

  /** The agents that come with NetroBot. One that cannot be read does not hide the others. */
  async catalogue(scope: Scope): Promise<CatalogueEntry[]> {
    this.person(scope);
    const { community } = this.options;
    const folders = await readdir(community, { withFileTypes: true }).catch(() => []);
    const found = await Promise.all(
      folders
        .filter((entry) => entry.isDirectory())
        .map(async ({ name: id }) => {
          const home = join(community, id);
          const entries = await readdir(home, { recursive: true, withFileTypes: true });
          const files = new Map<string, Uint8Array>();
          for (const entry of entries) {
            if (!entry.isFile()) continue;
            const path = join(entry.parentPath, entry.name);
            files.set(relative(home, path).split(sep).join('/'), await readFile(path));
          }
          return { id, pack: this.read(files) };
        })
        .map((work) => work.catch(() => undefined)),
    );
    return found
      .filter((entry) => entry !== undefined)
      .sort((a, b) => a.pack.name.localeCompare(b.pack.name));
  }

  /** The agent as a ZIP, and what is in it, for the person to read before sharing. */
  async save(
    scope: Scope,
    agentId: Id,
  ): Promise<{ name: string; zip: Uint8Array; files: { path: string; text: string }[] }> {
    this.person(scope);
    const agents = await this.options.plugins().use('agents');
    const agent = await agents.get(scope, agentId);
    if (!agent) throw new PluginFailure('not_found', 'That agent does not exist.');
    const rules = await this.options.scheduler.list(scope);
    const rule = rules
      .map((item) => item.rule)
      .find((item) => item.start.type === 'agent' && item.start.agentId === agentId);
    const gateways = await this.options
      .plugins()
      .use('gateways')
      .then((plugin) => plugin.list(scope))
      .catch(() => []);
    const tools = [
      ...new Set(
        gateways
          .filter(({ id }) => agent.gatewayIds.includes(id))
          .flatMap((gateway) => gateway.tools.map(({ pluginId }) => pluginId)),
      ),
    ];
    const top = {
      name: agent.name,
      role: agent.role,
      ...(agent.avatar && { avatar: agent.avatar }),
      ...(tools.length > 0 && { tools }),
      ...(rule &&
        'cron' in rule.on &&
        rule.start.type === 'agent' && {
          schedule: { cron: (rule.on as { cron: string }).cron, task: rule.start.text },
        }),
    };
    const files = [
      { path: 'AGENT.md', text: `---\n${stringify(top)}---\n${agent.instructions}\n` },
    ];
    for (const skill of await agents.skills(scope)) {
      if (!agent.skillIds.includes(skill.id)) continue;
      const folder = `skills/${skill.name.replace(/[^\w.-]+/g, '-')}`;
      const main = /^\ufeff?---/.test(skill.text)
        ? skill.text
        : `---\n${stringify({ name: skill.name, description: skill.description })}---\n${skill.text}`;
      files.push({ path: `${folder}/SKILL.md`, text: main });
      for (const file of skill.files) {
        if (file.text !== undefined) {
          files.push({ path: `${folder}/${file.path}`, text: file.text });
        }
      }
    }
    const zip = zipSync(Object.fromEntries(files.map((file) => [file.path, strToU8(file.text)])));
    const slug = agent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return { name: `${slug.replace(/^-|-$/g, '') || 'agent'}.zip`, zip, files };
  }

  private read(files: Map<string, Uint8Array>): AgentPack {
    const main = [...files.keys()].find((path) => path.toLowerCase() === 'agent.md')!;
    const whole = new TextDecoder().decode(files.get(main));
    if (whole.length > 50_000) throw bad('AGENT.md is too long.');
    const top = about(whole);
    const name = text(top.name, 60);
    if (name === '') throw bad('AGENT.md does not give the agent a name.');
    const instructions = whole.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    const schedule = top.schedule as { cron?: unknown; task?: unknown } | undefined;
    const when = text(schedule?.cron, 100);
    const task = text(schedule?.task, 2000);

    const skills: AgentPack['skills'] = [];
    const warnings: string[] = [];
    for (const path of files.keys()) {
      if (!/^skills\/[^/]+\/SKILL\.md$/i.test(path)) continue;
      const folder = path.slice(0, path.lastIndexOf('/') + 1);
      const own = new Map(
        [...files]
          .filter(([item]) => item.startsWith(folder))
          .map(([item, bytes]) => [item.slice(folder.length), bytes]),
      );
      const read = preview(own);
      warnings.push(...read.warnings.map((warning) => `${read.name}: ${warning}`));
      const { name, description, text: body, files: others } = read;
      skills.push({ name, description, text: body, files: others } satisfies Pick<
        Skill,
        'name' | 'description' | 'text' | 'files'
      >);
    }
    if (whole.match(hidden)) {
      warnings.push('It has hidden characters. They are shown below as [U+…].');
    }
    const wanted = Array.isArray(top.tools)
      ? top.tools.filter((item): item is string => typeof item === 'string').slice(0, 20)
      : [];
    const tools = wanted.map((id) => {
      const found = this.options.packages.find(({ manifest }) => manifest.id === id);
      return { id, name: found?.manifest.name ?? id, here: found !== undefined };
    });
    const author = text(top.author, 100);
    const avatar = text(top.avatar, 8);
    const more = text(top.about, 500);
    return {
      name,
      role: text(top.role, 200),
      instructions,
      prompt: withSkills(instructions, skills),
      settings: settings(top.settings),
      ...(avatar && { avatar }),
      ...(author && { author }),
      ...(more && { about: more }),
      ...(when && task && { schedule: { cron: when, task } }),
      tools,
      skills,
      warnings,
      shown: shown(whole),
    };
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can add or share agents.');
    }
  }
}
