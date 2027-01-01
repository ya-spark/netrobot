import { website } from '@netro-gateway/core';
import {
  type ActivityFilter,
  type Agent,
  type Gateways,
  type Id,
  type Json,
  type Page,
  PluginFailure,
  type PluginForm,
  type Scope,
} from '@netro-runtime/contracts';
import type { Session, Sessions } from '@netro-auth/core';
import {
  type DataFolder,
  getOption,
  type Limits,
  NetroRuntime,
  type PluginPackage,
  type PluginStatus,
  type Product,
  setOption,
} from '@netro-runtime/core';
import type { ActivityEntry, WorkflowRun } from '@netrobot/api';
import { withOwnTables } from './product-data/database.js';
import { migrations } from './product-data/migrations/index.js';
import { Brands } from './services/brands.js';
import { Artefacts, artefactWords, type Printer } from './services/artefacts.js';
import { Comments } from './services/comments.js';
import { Changes } from './services/changes.js';
import { Channels } from './services/channels.js';
import { Documents, libraryWords } from './services/documents.js';
import { GatewayService } from './services/gateways.js';
import { Happenings } from './services/happenings.js';
import { Live } from './services/live.js';
import { Mail } from './services/mail.js';
import { Shares } from './services/shares.js';
import { Users } from './services/users.js';
import { Intro } from './services/intro.js';
import { MainAgent } from './services/main-agent.js';
import { NewAgents } from './services/new-agents.js';
import { Packs } from './services/packs.js';
import { community } from './originals.js';
import { PastChats } from './services/past-chats.js';
import { ProfileService } from './services/profile.js';
import { Scheduler } from './services/scheduler.js';
import { sessionsIn } from './services/sessions.js';
import { Starters } from './services/starters.js';
import { Team } from './services/team.js';
import { Topics } from './services/topics.js';
import { Tips } from './services/tips.js';
import { type Installed, Updates } from './services/updates.js';
import {
  failure,
  lastOutput,
  isWorkflowTask,
  Workflows,
  workflowWords,
} from './services/workflows.js';

const ownVersion = '0.5.0';

/** What looks at or changes NetroBot itself, or starts work that nobody there may see. */
const settingUp = /^(netrobot-manage\.(?!ask_agent$)|workflows\.)/;

export interface NetroBotOptions {
  folder: DataFolder;
  packages: PluginPackage[];
  limits?: Partial<Limits>;
  /** Milliseconds to wait for work under way before a plugin is replaced. */
  drain?: number;
  /** NetroBot's own version. */
  version?: string;
  /** Set when it was installed from a download, which can update itself. */
  installed?: Installed;
}

/** The runtime, with everything that makes it NetroBot: the main assistant, schedules and more. */
export class NetroBot {
  readonly plugins: NetroRuntime['plugins'];
  readonly gate: NetroRuntime['gate'];
  readonly costs: NetroRuntime['costs'];
  readonly connections: NetroRuntime['connections'];
  readonly origins: NetroRuntime['origins'];
  readonly rules: NetroRuntime['rules'];
  /** What services ask in the middle of a call. */
  readonly questions: NetroRuntime['questions'];
  readonly library: NetroRuntime['library'];
  readonly backups: NetroRuntime['backups'];
  readonly skills: NetroRuntime['skills'];
  readonly learner: NetroRuntime['learner'];
  readonly memories: NetroRuntime['memories'];
  /** The folders on this computer that agents may work in. */
  readonly folders: NetroRuntime['folders'];
  readonly chats: NetroRuntime['chats'];
  readonly jobs: NetroRuntime['jobs'];
  readonly files: NetroRuntime['files'];
  readonly chatFiles: NetroRuntime['chatFiles'];
  readonly trails: NetroRuntime['trails'];
  readonly events: NetroRuntime['events'];
  readonly settings: NetroRuntime['settings'];
  readonly scopes: NetroRuntime['scopes'];
  readonly replacer: NetroRuntime['replacer'];
  readonly recovery: NetroRuntime['recovery'];
  readonly activity: NetroRuntime['activity'];
  readonly secrets: NetroRuntime['secrets'];
  readonly log: NetroRuntime['log'];
  readonly packs: Packs;
  readonly newAgents: NewAgents;
  /** The chats of each agent, and those with an answer that was not looked at. */
  readonly pastChats: PastChats;
  readonly scheduler: Scheduler;
  readonly workflows: Workflows;
  /** Work that starts when something happens. */
  readonly happenings: Happenings;
  readonly channels: Channels;
  readonly changes: Changes;
  readonly updates: Updates;
  readonly gateways: GatewayService;
  readonly main: MainAgent;
  readonly team: Team;
  /** Memories that are sorted in topics. */
  readonly topics: Topics;
  /** About the person, and how the main assistant should be. */
  readonly profile: ProfileService;
  readonly intro: Intro;
  readonly tips: Tips;
  /** Libraries of documents, and the tools for them. */
  readonly documents: Documents;
  /** Documents that the person and their agents write. */
  readonly brands: Brands;
  readonly artefacts: Artefacts;
  /** What is said about them, and what agents would change for it. */
  readonly comments: Comments;
  /** Tells everyone who has an artefact open what changed. */
  readonly live = new Live();
  /** The people the owner added, and what is shared with them. */
  readonly users: Users;
  readonly shares: Shares;
  readonly mail: Mail;
  /** What makes PDFs and pictures of artefacts, if the server has one. */
  printer: Printer | undefined;
  private readonly starters: Starters;
  private readonly sessions: Sessions;
  private clock: NodeJS.Timeout | undefined;
  private listening: NodeJS.Timeout | undefined;

  private constructor(
    options: NetroBotOptions,
    private readonly runtime: NetroRuntime,
  ) {
    const db = withOwnTables(runtime.db);
    const { pause, scopes, activity, log } = runtime;
    const version = options.version ?? ownVersion;
    this.plugins = runtime.plugins;
    this.gate = runtime.gate;
    this.costs = runtime.costs;
    this.connections = runtime.connections;
    // The tool for websites is one the owner has, but what it gives back was written by others.
    const isUntrusted = this.connections.untrusted.bind(this.connections);
    this.connections.untrusted = (pluginId, tool) =>
      tool === website.name || isUntrusted(pluginId, tool);
    this.origins = runtime.origins;
    this.rules = runtime.rules;
    this.questions = runtime.questions;
    this.library = runtime.library;
    this.backups = runtime.backups;
    this.skills = runtime.skills;
    this.learner = runtime.learner;
    this.memories = runtime.memories;
    this.folders = runtime.folders;
    this.chats = runtime.chats;
    this.jobs = runtime.jobs;
    this.files = runtime.files;
    this.chatFiles = runtime.chatFiles;
    this.trails = runtime.trails;
    this.events = runtime.events;
    this.settings = runtime.settings;
    this.scopes = runtime.scopes;
    this.replacer = runtime.replacer;
    this.recovery = runtime.recovery;
    this.activity = runtime.activity;
    this.secrets = runtime.secrets;
    this.log = runtime.log;
    this.sessions = sessionsIn(db);
    this.pastChats = new PastChats({ db, scopes, events: this.events });
    this.scheduler = new Scheduler({
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      pause,
      log,
      jobs: this.jobs,
      plugins: () => this.plugins,
      workflows: () => this.workflows,
      origins: this.origins,
      pastChats: this.pastChats,
      said: (scope, chatId, jobId) => this.said(scope, chatId, jobId),
      alert: (channelId, text, key) => this.channels.tellOwner(channelId, text, key),
      owner: () => this.ownerScope(),
    });
    this.workflows = new Workflows({
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      pause,
      log,
      jobs: this.jobs,
      costs: this.costs,
      origins: this.origins,
      gate: () => this.gate,
      rules: () => this.rules,
      plugins: () => this.plugins,
      gateways: async () => this.toolsBeside(await this.plugins.use('gateways')),
      owner: () => this.ownerScope(),
      said: (scope, chatId, jobId) => this.said(scope, chatId, jobId),
      ended: (run) => this.workflowEnded(run),
    });
    this.happenings = new Happenings({
      db,
      scopes,
      pause,
      log,
      costs: this.costs,
      origins: this.origins,
      plugins: () => this.plugins,
      scheduler: () => this.scheduler,
      workflows: () => this.workflows,
      owner: () => this.ownerScope(),
    });
    this.channels = new Channels({
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      log,
      jobs: this.jobs,
      pastChats: this.pastChats,
      gate: () => this.gate,
      rules: () => this.rules,
      plugins: () => this.plugins,
      owner: () => this.ownerScope(),
    });
    this.gateways = new GatewayService({
      db,
      packages: options.packages,
      connections: () => this.connections,
      plugins: () => this.plugins,
      main: (workspaceId) => this.main.id(workspaceId),
    });
    this.main = new MainAgent({
      db,
      packages: options.packages,
      plugins: () => this.plugins,
      defaultGateway: (scope) => this.gateways.default(scope),
    });
    this.topics = new Topics({
      db,
      scopes,
      plugins: () => this.plugins,
      memories: this.memories,
      main: this.main,
    });
    this.team = new Team({
      scopes,
      plugins: () => this.plugins,
      memories: this.memories,
      main: this.main,
    });
    this.documents = new Documents({
      db,
      folder: options.folder,
      scopes,
      activity,
      log,
      gate: () => this.gate,
      safety: () => this.plugins.use('safety'),
      main: (workspaceId) => this.main.id(workspaceId),
    });
    this.brands = new Brands({ db, scopes, activity });
    this.artefacts = new Artefacts({
      db,
      scopes,
      activity,
      gate: () => this.gate,
      safety: () => this.plugins.use('safety'),
      plugins: () => this.plugins,
      costs: () => this.costs,
      main: this.main,
      documents: this.documents,
      brands: this.brands,
      changed: (id) => this.live.tell(id, 'content'),
      printer: () => this.printer,
      mail: () => this.mail,
    });
    this.comments = new Comments({
      db,
      artefacts: this.artefacts,
      agent: async (scope, id) => (await this.plugins.use('agents')).get(scope, id),
      answer: (scope, agent, system, text) =>
        this.artefacts.answer(scope, agent, [
          { role: 'system', text: system },
          { role: 'user', text },
        ]),
      changed: (id) => this.live.tell(id, 'comments'),
    });
    this.users = new Users({ db, scopes, activity, sessions: this.sessions, live: this.live });
    this.shares = new Shares({
      ...{ db, scopes, activity, live: this.live },
      ...{ artefacts: this.artefacts, comments: this.comments, users: this.users },
    });
    this.mail = new Mail({
      scopes,
      activity,
      plugins: () => this.plugins,
      connections: () => this.connections,
    });
    this.events.on('core', 'agent.changed', async (scope, { agentId }) => {
      const { workspaceId } = scope;
      if (await (await this.plugins.use('agents')).get(this.ownerScope(), agentId)) return;
      await this.documents.forgetAgent(workspaceId, agentId);
      await this.artefacts.forgetAgent(workspaceId, agentId);
    });
    this.profile = new ProfileService({
      db,
      scopes,
      plugins: () => this.plugins,
      main: () => this.main,
      memories: () => this.memories,
      scheduler: () => this.scheduler,
      owner: () => this.ownerScope(),
      isShared: (scope) => this.channels.isShared(scope),
    });
    this.intro = new Intro({
      db,
      scopes,
      chats: this.chats,
      main: () => this.main,
      profile: this.profile,
    });
    this.tips = new Tips({
      db,
      scopes,
      plugins: () => this.plugins,
      connections: () => this.connections,
      channels: () => this.channels,
      backups: () => this.backups,
      costs: () => this.costs,
      rules: () => this.rules,
      profile: this.profile,
    });
    this.starters = new Starters({
      db,
      plugins: () => this.plugins,
      scheduler: this.scheduler,
      main: this.main,
    });
    this.changes = new Changes({
      memories: this.memories,
      team: this.team,
      db,
      scopes,
      activity,
      plugins: () => this.plugins,
      library: () => this.library,
      rules: () => this.rules,
      scheduler: () => this.scheduler,
      skills: this.skills,
      forms: (scope) => this.pluginForms(scope),
      saveSettings: (scope, pluginId, values) => this.saveSettings(scope, pluginId, values),
      jobs: this.jobs,
      owner: () => this.ownerScope(),
      main: (workspaceId) => this.main.id(workspaceId),
      pause: (scope, paused) => this.pauseEverything(scope, paused),
    });
    this.events.on('core', 'job.finished', (scope, { jobId, status }) =>
      this.report(scope, jobId, status),
    );
    this.updates = new Updates({
      db,
      folder: options.folder,
      scopes,
      packages: options.packages,
      version: version,
      ...(options.installed && { installed: options.installed }),
    });
    this.packs = new Packs({
      scopes,
      packages: options.packages,
      plugins: () => this.plugins,
      scheduler: this.scheduler,
      community,
    });
    this.newAgents = new NewAgents({
      scopes,
      packages: options.packages,
      plugins: () => this.plugins,
      costs: () => this.costs,
      main: this.main,
      team: this.team,
      documents: this.documents,
      artefacts: this.artefacts,
      scheduler: this.scheduler,
    });
  }

  /** Opens the data, and sets everything up. No plugin runs yet. */
  private static async open(options: NetroBotOptions): Promise<NetroBot> {
    const { folder, packages, limits, drain } = options;
    // The runtime asks for these only once it has started.
    const product: Product = {
      steps: migrations,
      oneAtATime: true,
      showsQuestions: true,
      profile: async (scope) => {
        const told = [await netrobot.profile.tell(scope), await netrobot.scheduler.earlier(scope)];
        return told.filter(Boolean).join('\n\n');
      },
      memories: (scope) => netrobot.channels.memories(scope),
      describeMemories: (scope, places) => netrobot.topics.describe(scope, places),
      forbid: async ({ scope, action }) =>
        settingUp.test(action.name) && (await netrobot.channels.isShared(scope))
          ? 'Others can read this chat, so NetroBot cannot be looked at or changed from here.'
          : undefined,
      beside: (gateways) => netrobot.workflows.beside(netrobot.toolsBeside(gateways)),
      toolWords: (id, tool) =>
        libraryWords(id, tool) ?? artefactWords(id, tool) ?? workflowWords(id),
      libraries: (scope, ids) => netrobot.documents.names(scope, ids),
      manage: {
        change: (scope, change) => netrobot.changes.ask(scope, change),
        pass: (scope, agentId, task) => netrobot.pass(scope, agentId, task),
      },
      tell: (text, key) => netrobot.tell(text, key),
      password: async (typed) => {
        const result = await netrobot.signIn({ password: typed });
        if ('token' in result) await netrobot.signOut(result.token);
        return 'token' in result;
      },
    };
    const runtime = await NetroRuntime.open({
      folder,
      packages,
      product,
      ...(limits && { limits }),
      ...(drain !== undefined && { drain }),
    });
    const netrobot: NetroBot = new NetroBot(options, runtime);
    return netrobot;
  }

  /** Opens the user's data, and starts every plugin. */
  static async start(options: NetroBotOptions): Promise<NetroBot> {
    const netrobot = await NetroBot.open(options);
    try {
      await netrobot.runtime.start();
      await netrobot.scheduler.tick();
      await netrobot.workflows.tick();
      netrobot.channels.watch();
      netrobot.clock = setInterval(() => netrobot.look(), 20_000);
      netrobot.clock.unref();
      netrobot.listening = setInterval(() => netrobot.channels.watch(), 3_000);
      netrobot.listening.unref();
      return netrobot;
    } catch (error) {
      await netrobot.runtime.close();
      throw error;
    }
  }

  /**
   * For the command line, to set a forgotten password. Only the sign-in plugin is started, so
   * it is safe while NetroBot runs. Everyone is signed out, and nothing else changes.
   */
  static async resetPassword(options: NetroBotOptions, password: string): Promise<void> {
    const netrobot = await NetroBot.open(options);
    const { plugins, replacer } = netrobot;
    try {
      try {
        const chosen = await replacer.chosen();
        await plugins.start(chosen.filter(({ manifest }) => manifest.type === 'accounts'));
        await netrobot.changePassword(netrobot.ownerScope(), password, 'password.reset');
      } finally {
        await plugins.stop();
      }
    } finally {
      await netrobot.runtime.close();
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.clock);
    clearInterval(this.listening);
    this.channels.stop();
    await this.scheduler.stop();
    await this.happenings.stop();
    await this.workflows.stop();
    await this.documents.stop();
    await this.runtime.stop();
    await this.channels.ended();
    await this.runtime.close();
  }

  private look(): void {
    void this.scheduler.tick();
    void this.happenings.tick();
    this.workflows.tick().catch((error: unknown) => {
      this.log('error', 'core', 'Could not look at the workflows', { reason: String(error) });
    });
  }

  /** The tools that NetroBot itself gives an agent, beside those of its gateways. */
  private toolsBeside(gateways: Gateways): Gateways {
    return this.artefacts.beside(this.documents.beside(gateways));
  }

  private ownerScope(): Scope {
    return this.runtime.ownerScope();
  }

  private accounts() {
    return this.plugins.use('accounts');
  }

  /** What the sign-in page says above the password. */
  async signInHint(): Promise<string | undefined> {
    const scope = this.scopes.make({ workspaceId: 'home' });
    const form = await (await this.accounts()).signInForm(scope);
    return (form as { description?: string }).description;
  }

  async signIn(
    details: Json,
  ): Promise<{ token: string } | { refused: string; retryAfter?: number }> {
    const scope = this.scopes.make({ workspaceId: 'home' });
    const result = await (await this.accounts()).signIn(scope, details);
    if ('refused' in result) return result;
    return { token: await this.sessions.create(result.user.id, result.mustChange === true) };
  }

  session(token: string): Promise<Session | undefined> {
    return this.sessions.find(token);
  }

  signOut(token: string): Promise<void> {
    return this.sessions.end(token);
  }

  /** For the person. Every session ends, so they sign in again with the new one. */
  async changePassword(scope: Scope, password: string, action = 'password.changed') {
    const { userId } = this.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'A person must change the password.');
    }
    await (await this.accounts()).setPassword(scope, userId, password);
    await this.sessions.endAll(userId);
    await this.activity.add(scope, {
      by: { type: 'user', id: userId },
      action,
      summary: action === 'password.reset' ? 'Reset the password' : 'Changed the password',
      result: 'done',
      decidedBy: { userId },
    });
  }

  /** Signs in the one who has just chosen a password. */
  newSession(userId: Id): Promise<string> {
    return this.sessions.create(userId, false);
  }

  async needsSetup(scope: Scope): Promise<boolean> {
    const { workspaceId } = this.scopes.check(scope);
    return (await getOption(this.runtime.db, workspaceId, 'setup')) === undefined;
  }

  /**
   * Gives every agent that has no AI model one from the plugin the owner chose. Asking for the
   * list of models also shows that the key works.
   */
  async finishSetup(scope: Scope, pluginId: string, timeZone?: string): Promise<string> {
    const { workspaceId } = this.scopes.check(scope);
    const models = await (await this.plugins.use('models', pluginId)).list(scope);
    const chosen =
      models.find(({ suggested }) => suggested) ?? models.find(({ tools }) => tools) ?? models[0];
    if (!chosen) {
      throw new PluginFailure('not_found', 'No model was found. Add one and try again.');
    }
    const agents = await this.plugins.use('agents');
    for (const agent of await agents.list(scope)) {
      if (!agent.model) {
        await agents.update(scope, agent.id, { model: { pluginId, model: chosen.id } });
      }
    }
    await setOption(this.runtime.db, workspaceId, 'setup', true);
    await this.starterSkills(scope, timeZone);
    const main = await this.main.id(workspaceId);
    if (main && (await this.chats.list(scope, main)).items.length === 0) {
      await this.intro.start(scope);
      await this.tips.begin(scope);
    }
    return chosen.id;
  }

  /** Gives the user the skills to start with, once. NetroBot works without them. */
  async starterSkills(scope: Scope, timeZone?: string): Promise<void> {
    this.scopes.check(scope);
    try {
      if (await this.needsSetup(scope)) return;
      const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      await this.starters.add(scope, zone);
    } catch (error) {
      this.log('warn', 'core', 'Could not add the starter skills', { reason: String(error) });
    }
  }

  status(): PluginStatus[] {
    return this.runtime.status();
  }

  /** Holds back every action in the workspace, or lets them go on. */
  pauseEverything(scope: Scope, paused: boolean): Promise<void> {
    return this.runtime.pauseEverything(scope, paused);
  }

  isPaused(scope: Scope): boolean {
    return this.runtime.isPaused(scope);
  }

  /** Every plugin in use, with what the settings screen needs. */
  pluginForms(scope: Scope): Promise<PluginForm[]> {
    return this.runtime.pluginForms(scope);
  }

  /** Only for a person. */
  saveSettings(scope: Scope, pluginId: string, values: { [name: string]: Json }): Promise<void> {
    return this.runtime.saveSettings(scope, pluginId, values);
  }

  /**
   * Makes Netro, also when it went missing, and has everything about the agents as it should be.
   * Without the tools Netro needs, one agent is made instead, once. Gives back one it made.
   */
  async firstAgent(scope: Scope): Promise<Agent | undefined> {
    const { workspaceId } = this.scopes.check(scope);
    const { db } = this.runtime;
    if (this.main.possible()) {
      const before = await this.main.find(scope);
      const { id } = await this.main.make(scope);
      await this.team.settle(scope);
      if (before) return undefined;
      await setOption(db, workspaceId, 'firstAgent', id);
      return this.main.find(scope);
    }
    if ((await getOption(db, workspaceId, 'firstAgent')) !== undefined) return undefined;
    const agents = await this.plugins.use('agents');
    const [template] = await agents.templates(scope);
    if (!template || (await agents.list(scope)).length > 0) return undefined;
    const agent = await agents.create(scope, { templateId: template.templateId });
    await setOption(db, workspaceId, 'firstAgent', agent.id);
    return agent;
  }

  /** The agents that are at work right now. One that waits for an answer is not. */
  async working(scope: Scope): Promise<Id[]> {
    const { workspaceId } = this.scopes.check(scope);
    const open = await this.runtime.db
      .selectFrom('jobs')
      .select(['id', 'agentId'])
      .where('workspaceId', '=', workspaceId)
      .where('state', '=', 'open')
      .execute();
    const busy = await Promise.all(
      open.map(async ({ id, agentId }) =>
        (await this.jobs.status(scope, id).catch(() => undefined)) === 'running' ? [agentId] : [],
      ),
    );
    return [...new Set(busy.flat())];
  }

  /** The main assistant gives a task to another agent, and waits for what it says. */
  private async pass(scope: Scope, agentId: Id, task: string) {
    const { workspaceId, agentId: asker } = this.scopes.check(scope);
    const main = await this.main.id(workspaceId);
    // Only one step: the one the task goes to is never the main assistant, so it cannot pass it on.
    if (asker === undefined || asker !== main || agentId === main) {
      throw new PluginFailure('not_allowed', 'Only the main assistant can pass on a task.');
    }
    const owner = this.ownerScope();
    const agent = await (await this.plugins.use('agents')).get(owner, agentId);
    if (!agent) throw new PluginFailure('not_found', 'That agent does not exist.');
    const chatId = await this.channels.chatFor(scope, agentId, task);
    const job = await this.jobs.send(owner, {
      agentId,
      ...(chatId !== undefined && { chatId }),
      text: task,
      from: { type: 'agent', id: asker },
    });
    for (const end = Date.now() + 8 * 60_000; Date.now() < end;) {
      const status = await this.jobs.status(owner, job.id);
      if (status === 'waiting') {
        return { status, reply: `${agent.name} is waiting for your approval.` };
      }
      if (status === 'done' || status === 'failed' || status === 'stopped') {
        const reply = await this.said(owner, job.chatId, job.id);
        // The answer may hold something from an account, so this chat is marked like that one.
        await this.origins.carry(scope, job.chatId);
        return { status: status === 'done' ? ('done' as const) : ('failed' as const), reply };
      }
      await new Promise((done) => setTimeout(done, 200));
    }
    return { status: 'waiting' as const, reply: `${agent.name} is still working on it.` };
  }

  private async said(scope: Scope, chatId: Id, jobId: Id): Promise<string> {
    const texts: string[] = [];
    let after: string | undefined;
    do {
      const page = await this.chats.messages(scope, chatId, after);
      texts.push(...page.items.filter((m) => m.jobId === jobId).map((m) => m.text));
      after = page.next;
    } while (after !== undefined);
    return texts.join('\n');
  }

  /** What was done, newest first, with the chat each entry belongs to. */
  async history(scope: Scope, filter: ActivityFilter): Promise<Page<ActivityEntry>> {
    const { workspaceId } = this.scopes.check(scope);
    const page = await this.activity.list(scope, filter);
    const jobIds = page.items.flatMap(({ jobId }) => jobId ?? []);
    const jobs = await this.runtime.db
      .selectFrom('jobs')
      .select(['id', 'chatId'])
      .where('workspaceId', '=', workspaceId)
      .where('id', 'in', jobIds)
      .execute();
    const chatOf = new Map(jobs.map(({ id, chatId }) => [id, chatId]));
    const place = ({ chatId, jobId }: ActivityEntry) => chatId ?? chatOf.get(jobId ?? '');
    const wanted = [...new Set(page.items.flatMap((entry) => place(entry) ?? []))];
    const chats = await this.runtime.db
      .selectFrom('chats')
      .select(['id', 'agentId'])
      .where('workspaceId', '=', workspaceId)
      .where('id', 'in', wanted)
      .execute();
    const users = new Map<Id, string>();
    for (const { by } of page.items) {
      if (by.type !== 'user' || by.id === 'owner' || users.has(by.id)) continue;
      users.set(by.id, (await this.users.find(by.id))?.name ?? 'A user who was removed');
    }
    const items = page.items.map((entry) => {
      const chat = chats.find(({ id }) => id === place(entry));
      const person = users.get(entry.by.id);
      return {
        ...entry,
        ...(chat && { chat: { agentId: chat.agentId, chatId: chat.id } }),
        ...(person !== undefined && { person }),
      };
    });
    return { ...page, items };
  }

  /** When scheduled work ends, the main assistant says so in its newest chat. */
  private async report(scope: Scope, jobId: Id, status: string): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    const owner = this.ownerScope();
    const main = await this.main.id(workspaceId);
    const job = await this.runtime.db
      .selectFrom('jobs')
      .select(['agentId', 'chatId', 'fromType', 'fromId'])
      .where((is) => is.and({ workspaceId, id: jobId }))
      .executeTakeFirst();
    if (!main || !job || job.fromType !== 'schedule' || job.agentId === main) return;
    // Told once, when the whole workflow has ended.
    if (isWorkflowTask(job.fromId)) return;
    const agents = await this.plugins.use('agents');
    const agent = await agents.get(owner, job.agentId);
    if (!agent) return;
    const reply = (await this.said(owner, job.chatId, jobId)).slice(0, 1000);
    const text =
      status === 'done'
        ? `${agent.name} finished its scheduled work:\n\n${reply}`
        : `${agent.name} could not finish its scheduled work. Its chat says why.`;
    await this.tell(text, `report/${jobId}`);
  }

  private async workflowEnded(run: WorkflowRun): Promise<void> {
    await this.scheduler.workflowEnded(run.id);
    // The person sees one they started themselves on its screen.
    if (run.from === 'person' || run.state === 'stopped') return;
    const text =
      run.state === 'done'
        ? `The workflow "${run.name}" finished:\n\n${lastOutput(run)}`.slice(0, 1000)
        : `The workflow "${run.name}" stopped. ${failure(run) ?? ''}`;
    await this.tell(text.trim(), `workflow/${run.id}`);
  }

  /** The main assistant says something in its newest chat. */
  private async tell(text: string, key: string): Promise<void> {
    const owner = this.ownerScope();
    const main = await this.main.id('home');
    if (!main || !(await (await this.plugins.use('agents')).get(owner, main))) return;
    const [newest] = (await this.pastChats.list(owner, main)).items;
    const chatId =
      newest?.id ?? (await this.chats.create(owner, { agentId: main, title: 'News' })).id;
    await this.chats.add(owner, { chatId, from: 'agent', text }, key);
  }

  /** Whether the owner lets other devices on the home network open the web app. */
  async shared(): Promise<boolean> {
    return (await getOption<boolean>(this.runtime.db, 'home', 'shared')) === true;
  }

  async setShared(scope: Scope, on: boolean): Promise<void> {
    const { userId } = this.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can change who reaches NetroBot.');
    }
    await setOption(this.runtime.db, 'home', 'shared', on);
    await this.activity.add(scope, {
      by: { type: 'user', id: userId },
      action: 'sharing.changed',
      summary: on ? 'Let the home network open NetroBot' : 'Closed NetroBot to the home network',
      result: 'done',
      decidedBy: { userId },
    });
  }
}
