import { type Id, PluginFailure, type Scope, type Skill } from '@netrobot/contracts';
import type { AgentPack } from '@netrobot/contracts/api';
import { strToU8, zipSync } from 'fflate';
import { stringify } from 'yaml';
import type { PluginPackage } from '../packages.js';
import type { Plugins } from '../plugins.js';
import type { Scheduler } from './scheduler.js';
import type { Scopes } from './scopes.js';
import {
  about,
  filesAt,
  folderWith,
  hidden,
  preview,
  shown,
  type Skills,
  unzip,
} from './skills.js';

export interface PacksOptions {
  scopes: Scopes;
  packages: PluginPackage[];
  plugins: () => Plugins;
  skills: Skills;
  scheduler: Scheduler;
}

const bad = (message: string) => new PluginFailure('invalid', message);
const text = (value: unknown, most: number) =>
  typeof value === 'string' ? value.trim().slice(0, most) : '';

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

  /**
   * Adds what the person has read. It gets only the gateways chosen here, and its schedule is
   * saved switched off.
   */
  async add(scope: Scope, pack: AgentPack, gatewayIds: Id[], timeZone: string): Promise<Id> {
    this.person(scope);
    const agents = await this.options.plugins().use('agents');
    if (pack.name.trim() === '') throw bad('An agent needs a name.');
    const agent = await agents.create(scope, {
      name: pack.name,
      role: pack.role,
      ...(pack.avatar && { avatar: pack.avatar }),
      instructions: pack.instructions,
      ...(await this.model(scope)),
      gatewayIds,
      skillIds: [],
    });
    for (const skill of pack.skills) {
      // A skill of the same name that is already there is left as the person had it.
      const before = (await agents.skills(scope)).find(({ name }) => name === skill.name);
      if (before) {
        const own = (await agents.get(scope, agent.id))!;
        await agents.update(scope, agent.id, { skillIds: [...own.skillIds, before.id] });
      } else await this.options.skills.add(scope, skill, [agent.id], 'community');
    }
    if (pack.schedule) {
      await this.options.scheduler.save(scope, {
        name: `${pack.name}`.slice(0, 60),
        on: { type: 'time', cron: pack.schedule.cron, timeZone },
        start: { type: 'agent', agentId: agent.id, text: pack.schedule.task },
        paused: true,
      });
    }
    return agent.id;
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
    return {
      name,
      role: text(top.role, 200),
      instructions,
      ...(avatar && { avatar }),
      ...(author && { author }),
      ...(when && task && { schedule: { cron: when, task } }),
      tools,
      skills,
      warnings,
      shown: shown(whole),
    };
  }

  /** The model the person's other agents use. A package's own suggestion is not followed. */
  private async model(scope: Scope) {
    const agents = await this.options.plugins().use('agents');
    const found = (await agents.list(scope)).find((agent) => agent.model)?.model;
    return found ? { model: found } : {};
  }

  private person(scope: Scope): void {
    if (this.options.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can add or share agents.');
    }
  }
}
