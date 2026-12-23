import type { Id, Scope } from './basics.js';
import type { Draft } from './core.js';
import type { Base, Movable } from './plugin.js';

export interface Agent {
  id: Id;
  name: string;
  role: string;
  avatar?: string;
  instructions: string;
  model?: { pluginId: string; model: string };
  /** What it can reach. The safety plugin's rules say what it may do there. */
  gatewayIds: Id[];
  skillIds: Id[];
  /** The memories it uses, "own" being its own. Without any choice, its own and the shared one. */
  memoryIds?: Id[];
}

export type Template = Omit<Agent, 'id'> & { templateId: string };

/** A folder with a SKILL.md file. It gives no permissions, and its scripts do not run. */
export interface Skill {
  id: Id;
  name: string;
  description: string;
  /** The whole SKILL.md. */
  text: string;
  /** What else is in its folder. A file that is not text has only its name. */
  files: { path: string; fileId?: Id; text?: string }[];
  madeBy: 'person' | 'agent' | 'community';
}

/** Skills stay in the shared folder, so only agents move when this plugin is replaced. */
export interface Agents extends Base, Movable<Agent> {
  list(scope: Scope): Promise<Agent[]>;
  get(scope: Scope, id: Id): Promise<Agent | undefined>;
  create(scope: Scope, from: { templateId: string } | Omit<Agent, 'id'>): Promise<Agent>;
  update(scope: Scope, id: Id, change: Partial<Omit<Agent, 'id'>>): Promise<Agent>;
  delete(scope: Scope, id: Id): Promise<void>;
  templates(scope: Scope): Promise<Template[]>;
  skills(scope: Scope): Promise<Skill[]>;
  saveSkill(scope: Scope, skill: Draft<Skill>): Promise<Skill>;
  deleteSkill(scope: Scope, id: Id): Promise<void>;
}
