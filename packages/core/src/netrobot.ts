import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Action,
  type Agents,
  type Automation,
  type Agent,
  type Channel,
  type Core,
  type Gateways,
  type Id,
  type Interfaces,
  type Json,
  type Manifest,
  type Memory,
  type Models,
  type Plugin,
  PluginFailure,
  type PluginForm,
  type PluginType,
  type Safety,
  type Scope,
  type Tools,
} from '@netrobot/contracts';
import { ActivityLog } from './data/activity.js';
import { type Database, openDatabase } from './data/database.js';
import { type DataFolder, prepareFolder } from './data/folder.js';
import { type Log, openLog } from './data/log.js';
import { getOption, setOption } from './data/options.js';
import { Secrets } from './data/secrets.js';
import type { PluginPackage } from './packages.js';
import { Recovery } from './recovery.js';
import { Replacer } from './replacer.js';
import { Plugins, type PluginStatus, type Services } from './plugins.js';
import { ChatFiles } from './services/chat-files.js';
import { CoreChats, PluginChats } from './services/chats.js';
import { Connections } from './services/connections.js';
import { Intro } from './services/intro.js';
import { ProfileService } from './services/profile.js';
import { Tips } from './services/tips.js';
import { Costs } from './services/costs.js';
import { moveData } from './services/data-steps.js';
import { Documents, libraryWords } from './services/documents.js';
import { EventHub } from './services/events.js';
import { PluginFiles } from './services/files.js';
import { Gate } from './services/gate.js';
import { BackupService } from './services/backups.js';
import { type Installed, Updates } from './services/updates.js';
import { Changes } from './services/changes.js';
import { MainAgent } from './services/main-agent.js';
import { Channels } from './services/channels.js';
import { Packs } from './services/packs.js';
import { Rules } from './services/rules.js';
import { Scheduler } from './services/scheduler.js';
import { Skills } from './services/skills.js';
import { Jobs } from './services/jobs.js';
import { GatewayService } from './services/gateways.js';
import { Library } from './services/library.js';
import { Memories } from './services/memories.js';
import { Learner } from './services/learner.js';
import { Pause } from './services/pause.js';
import { Scopes } from './services/scopes.js';
import { Starters } from './services/starters.js';
import { Settings } from './services/settings.js';
import { type Session, Sessions } from './services/sessions.js';
import { PluginStore } from './services/store.js';
import { Trails } from './services/trails.js';
import type { Limits } from './supervisor.js';

const day = 24 * 60 * 60_000;
/** Long enough for any job that is still being tried again. */
const keepCalls = 30 * day;

export interface NetroBotOptions {
  folder: DataFolder;
  packages: PluginPackage[];
  limits?: Partial<Limits>;
  /** Milliseconds to wait for work under way before a plugin is replaced. */
  drain?: number;
  /** NetroBot's own version, which an added plugin must work with. */
  version?: string;
  /** Set when it was installed from a download, which can update itself. */
  installed?: Installed;
}

/** The core: everything that plugins cannot safely do for themselves. */
export class NetroBot {
  readonly plugins: Plugins;
  readonly gate: Gate;
  readonly costs: Costs;
  readonly connections: Connections;
  readonly rules: Rules;
  readonly packs: Packs;
  readonly library: Library;
  readonly scheduler: Scheduler;
  readonly channels: Channels;
  readonly changes: Changes;
  readonly backups: BackupService;
  readonly updates: Updates;
  readonly gateways: GatewayService;
  readonly main: MainAgent;
  /** About the person, and how the main assistant should be. */
  readonly profile: ProfileService;
  readonly intro: Intro;
  readonly tips: Tips;
  private readonly starters: Starters;
  private clock: NodeJS.Timeout | undefined;
  private listening: NodeJS.Timeout | undefined;
  readonly skills: Skills;
  readonly learner: Learner;
  /** Which memories there are, and who uses them. */
  readonly memories: Memories;
  readonly chats: CoreChats;
  readonly jobs: Jobs;
  /** The files the user adds. */
  readonly files: PluginFiles;
  /** The files that agents write in chats. */
  readonly chatFiles: ChatFiles;
  /** What each job did on the way to its answer. */
  readonly trails: Trails;
  /** Libraries of documents, and the tools for them. */
  readonly documents: Documents;
  readonly events: EventHub;
  readonly settings: Settings;
  readonly scopes: Scopes;
  readonly replacer: Replacer;
  readonly recovery: Recovery;
  private readonly tidying: NodeJS.Timeout;
  private readonly sessions: Sessions;

  private constructor(
    private readonly options: NetroBotOptions,
    private readonly db: Database,
    readonly secrets: Secrets,
    private readonly pause: Pause,
    readonly activity: ActivityLog,
    readonly log: Log,
  ) {
    this.scopes = new Scopes();
    const { scopes } = this;
    this.files = new PluginFiles(db, scopes, options.folder.files, 'core');
    this.chatFiles = new ChatFiles({ db, scopes, files: this.files, activity });
    this.trails = new Trails({
      db,
      log,
      runtime: () => this.plugins.use('runtime'),
      clean: (text) => secrets.redactor.clean(text),
      fileOf: (workspaceId, callId) => this.chatFiles.byCall(workspaceId, callId),
    });
    this.chats = new CoreChats(db, scopes, (scope, chatId) => this.chatFiles.forget(scope, chatId));
    this.events = new EventHub(scopes, log);
    this.settings = new Settings(db, scopes, secrets);
    this.gate = new Gate({
      db,
      scopes,
      activity,
      redactor: secrets.redactor,
      events: this.events,
      pause,
      safety: () => this.plugins.use('safety'),
      describe: (scope, rule) => this.rules.describe(scope, rule),
    });
    this.costs = new Costs(db, scopes);
    this.sessions = new Sessions(db);
    this.jobs = new Jobs({
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      pause,
      log,
      trails: this.trails,
      goOn: (workspaceId, jobId) => this.costs.goOn(workspaceId, jobId),
      runtime: () => this.plugins.use('runtime'),
    });
    this.scheduler = new Scheduler({
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      pause,
      log,
      jobs: this.jobs,
      plugins: () => this.plugins,
      owner: () => this.ownerScope(),
    });
    this.channels = new Channels({
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      log,
      jobs: this.jobs,
      gate: () => this.gate,
      rules: () => this.rules,
      plugins: () => this.plugins,
      owner: () => this.ownerScope(),
    });
    this.gateways = new GatewayService({
      db,
      plugins: () => this.plugins,
      main: (workspaceId) => this.main.id(workspaceId),
    });
    this.main = new MainAgent({
      db,
      packages: options.packages,
      plugins: () => this.plugins,
      defaultGateway: (scope) => this.gateways.default(scope),
    });
    this.memories = new Memories({ db, scopes, plugins: () => this.plugins });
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
    this.events.on('core', 'agent.changed', async (scope, { agentId }) => {
      const { workspaceId } = scope;
      if (await (await this.plugins.use('agents')).get(this.ownerScope(), agentId)) return;
      await this.documents.forgetAgent(workspaceId, agentId);
    });
    this.profile = new ProfileService({
      db,
      scopes,
      plugins: () => this.plugins,
      main: () => this.main,
      memories: () => this.memories,
      scheduler: () => this.scheduler,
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
      db,
      scopes,
      activity,
      plugins: () => this.plugins,
      library: () => this.library,
      rules: () => this.rules,
      scheduler: () => this.scheduler,
      jobs: this.jobs,
      owner: () => this.ownerScope(),
      main: (workspaceId) => this.main.id(workspaceId),
      pause: (scope, paused) => this.pauseEverything(scope, paused),
    });
    this.events.on('core', 'job.finished', (scope, { jobId, status }) =>
      this.report(scope, jobId, status),
    );
    this.backups = new BackupService({
      db,
      folder: options.folder,
      scopes,
      activity,
      tell: (text, key) => this.tell(text, key),
    });
    this.updates = new Updates({
      db,
      folder: options.folder,
      scopes,
      packages: options.packages,
      version: options.version ?? '0.5.0',
      ...(options.installed && { installed: options.installed }),
    });
    this.skills = new Skills({ scopes, plugins: () => this.plugins });
    this.packs = new Packs({
      scopes,
      packages: options.packages,
      plugins: () => this.plugins,
      skills: this.skills,
      scheduler: this.scheduler,
    });
    this.learner = new Learner({
      memories: this.memories,
      db,
      scopes,
      chats: this.chats,
      events: this.events,
      plugins: () => this.plugins,
      costs: this.costs,
      clean: (text) => secrets.redactor.clean(text),
      log,
    });
    this.rules = new Rules({
      scopes,
      packages: options.packages,
      plugins: () => this.plugins,
      gate: () => this.gate,
      libraries: (scope, ids) => this.documents.names(scope, ids),
      ownTool: libraryWords,
    });
    this.connections = new Connections({
      db,
      scopes,
      secrets,
      folder: options.folder.plugins,
      packages: options.packages,
      plugins: () => this.plugins,
    });
    this.plugins = new Plugins({
      signIn: (pluginId, signInId) => this.connections.keys(pluginId, signInId),
      services: (manifest, dataSet) => this.services(manifest, dataSet),
      guard: (user, used, calls, signInId) => this.guard(user, used, calls, signInId),
      prepare: (manifest, plugin, core, dataSet) => this.prepare(manifest, plugin, core, dataSet),
      onState: ({ slot, dataSet }, state) => {
        // A plugin that starts again also signs up for its events again.
        if (state !== 'active') this.events.forget(dataSet);
        if (state === 'failed') void this.replacer.failed(slot, dataSet);
      },
      ...(options.limits && { limits: options.limits }),
    });
    this.replacer = new Replacer({
      db,
      scopes,
      plugins: this.plugins,
      packages: options.packages,
      folder: options.folder,
      activity,
      events: this.events,
      log,
      ...(options.drain !== undefined && { drain: options.drain }),
    });
    this.library = new Library({
      db,
      scopes,
      folder: options.folder,
      secrets,
      packages: options.packages,
      plugins: () => this.plugins,
      replacer: () => this.replacer,
      password: async (typed) => {
        const result = await this.signIn({ password: typed });
        if ('token' in result) await this.signOut(result.token);
        return 'token' in result;
      },
      version: options.version ?? '0.5.0',
      describe: async (scope, { chatId, messageId }) => {
        let after: string | undefined;
        do {
          const page = await this.chats.messages(scope, chatId, after);
          const found = page.items.find(({ id }) => id === messageId);
          if (found) return found.text.slice(0, 200);
          after = page.next;
        } while (after !== undefined);
        return 'A job';
      },
    });
    this.recovery = new Recovery(db, options.packages);
    this.tidying = setInterval(() => void this.tidy(), day);
  }

  /** Opens the user's data, and starts every plugin. */
  static async start(options: NetroBotOptions): Promise<NetroBot> {
    const { folder } = options;
    await prepareFolder(folder);
    const db = await openDatabase(folder.database);
    try {
      const secrets = await Secrets.open(db, folder.key);
      const clean = (text: string) => secrets.redactor.clean(text);
      const log = openLog({ folder: folder.logs, clean });
      const activity = new ActivityLog(db, clean);
      const netrobot = new NetroBot(options, db, secrets, await Pause.open(db), activity, log);
      await netrobot.tidy();
      await netrobot.plugins.start(await netrobot.replacer.chosen());
      await netrobot.replacer.started();
      await netrobot.jobs.carryOn();
      await netrobot.scheduler.tick();
      netrobot.channels.watch();
      netrobot.clock = setInterval(() => {
        void netrobot.scheduler.tick();
        void netrobot.backups.tick().catch(() => undefined);
      }, 20_000);
      netrobot.clock.unref();
      netrobot.listening = setInterval(() => netrobot.channels.watch(), 3_000);
      netrobot.listening.unref();
      return netrobot;
    } catch (error) {
      await db.destroy();
      throw error;
    }
  }

  /**
   * For the command line, to set a forgotten password. Only the sign-in plugin is started, so
   * it is safe while NetroBot runs. Everyone is signed out, and nothing else changes.
   */
  static async resetPassword(options: NetroBotOptions, password: string): Promise<void> {
    const { folder } = options;
    await prepareFolder(folder);
    const db = await openDatabase(folder.database);
    try {
      const secrets = await Secrets.open(db, folder.key);
      const clean = (text: string) => secrets.redactor.clean(text);
      const log = openLog({ folder: folder.logs, clean });
      const activity = new ActivityLog(db, clean);
      const netrobot = new NetroBot(options, db, secrets, await Pause.open(db), activity, log);
      clearInterval(netrobot.tidying);
      try {
        const chosen = await netrobot.replacer.chosen();
        await netrobot.plugins.start(chosen.filter(({ manifest }) => manifest.type === 'accounts'));
        await netrobot.changePassword(netrobot.ownerScope(), password, 'password.reset');
      } finally {
        await netrobot.plugins.stop();
      }
    } finally {
      await db.destroy();
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.tidying);
    clearInterval(this.clock);
    clearInterval(this.listening);
    this.channels.stop();
    await this.scheduler.stop();
    await this.replacer.stop();
    await this.learner.stop();
    this.trails.stop();
    await this.documents.stop();
    await this.plugins.stop();
    await this.channels.ended();
    await this.db.destroy();
  }

  /** Clears old history for those who asked for it, and what is no longer needed. */
  private async tidy(): Promise<void> {
    try {
      await this.activity.clearOld();
      await this.chats.clearOld();
      await this.gate.forget(new Date(Date.now() - keepCalls).toISOString());
    } catch (error) {
      this.log('error', 'core', 'Could not clear old entries', {
        reason: (error as Error).message,
      });
    }
  }

  private ownerScope(): Scope {
    return this.scopes.make({ workspaceId: 'home', userId: 'owner' });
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
    return (await getOption(this.db, workspaceId, 'setup')) === undefined;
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
    await setOption(this.db, workspaceId, 'setup', true);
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
    return this.plugins.status();
  }

  /** Holds back every action in the workspace, or lets them go on. */
  async pauseEverything(scope: Scope, paused: boolean): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    await this.pause.set(workspaceId, paused);
    await this.jobs.hold(workspaceId, paused);
    this.events.emit(scope, 'everything.paused', { paused });
  }

  /**
   * Makes the first agent of a workspace, once. Gives nothing back if that was done before, so
   * that one the user deleted does not come back.
   */
  async firstAgent(scope: Scope): Promise<Agent | undefined> {
    const { workspaceId } = this.scopes.check(scope);
    if ((await getOption(this.db, workspaceId, 'firstAgent')) !== undefined) return undefined;
    const agents = await this.plugins.use('agents');
    if (this.main.possible() && (await agents.list(scope)).length === 0) {
      const netro = await this.main.make(scope);
      await setOption(this.db, workspaceId, 'firstAgent', netro.id);
      return netro;
    }
    const [template] = await agents.templates(scope);
    if (!template || (await agents.list(scope)).length > 0) return undefined;
    const agent = await agents.create(scope, { templateId: template.templateId });
    await setOption(this.db, workspaceId, 'firstAgent', agent.id);
    return agent;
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
    const job = await this.jobs.send(owner, {
      agentId,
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

  /** When scheduled work ends, the main assistant says so in its newest chat. */
  private async report(scope: Scope, jobId: Id, status: string): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    const owner = this.ownerScope();
    const main = await this.main.id(workspaceId);
    const job = await this.db
      .selectFrom('jobs')
      .select(['agentId', 'chatId', 'fromType'])
      .where((is) => is.and({ workspaceId, id: jobId }))
      .executeTakeFirst();
    if (!main || !job || job.fromType !== 'schedule' || job.agentId === main) return;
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

  /** The main assistant says something in its newest chat. */
  private async tell(text: string, key: string): Promise<void> {
    const owner = this.ownerScope();
    const main = await this.main.id('home');
    if (!main || !(await (await this.plugins.use('agents')).get(owner, main))) return;
    const [newest] = (await this.chats.list(owner, main)).items;
    const chatId =
      newest?.id ?? (await this.chats.create(owner, { agentId: main, title: 'News' })).id;
    await this.chats.add(owner, { chatId, from: 'agent', text }, key);
  }

  /** Whether the owner lets other devices on the home network open the web app. */
  async shared(): Promise<boolean> {
    return (await getOption<boolean>(this.db, 'home', 'shared')) === true;
  }

  async setShared(scope: Scope, on: boolean): Promise<void> {
    const { userId } = this.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can change who reaches NetroBot.');
    }
    await setOption(this.db, 'home', 'shared', on);
    await this.activity.add(scope, {
      by: { type: 'user', id: userId },
      action: 'sharing.changed',
      summary: on ? 'Let the home network open NetroBot' : 'Closed NetroBot to the home network',
      result: 'done',
      decidedBy: { userId },
    });
  }

  isPaused(scope: Scope): boolean {
    return this.pause.isOn(this.scopes.check(scope).workspaceId);
  }

  /** Every plugin in use, with what the settings screen needs. Secrets are never given back. */
  async pluginForms(scope: Scope): Promise<PluginForm[]> {
    this.scopes.check(scope);
    const forms: PluginForm[] = [];
    for (const status of this.status()) {
      const manifest = this.manifest(status.id);
      const { name, description, settings } = manifest;
      forms.push({
        ...status,
        name,
        description,
        ...(settings && {
          settings: { schema: settings, ...(await this.settings.form(scope, manifest)) },
        }),
      });
    }
    return forms;
  }

  /** Only for a person. A plugin has no way to reach this. */
  async saveSettings(scope: Scope, pluginId: string, values: { [name: string]: Json }) {
    if (this.scopes.check(scope).userId === undefined) {
      throw new PluginFailure('not_allowed', 'A person must change settings.');
    }
    await this.settings.save(scope, this.manifest(pluginId), values);
  }

  private manifest(pluginId: string): Manifest {
    const found = this.options.packages.find(({ manifest }) => manifest.id === pluginId);
    if (!found) throw new PluginFailure('not_found', 'That plugin does not exist.');
    return found.manifest;
  }

  private services(manifest: Manifest, dataSet: string): Services {
    const { db, scopes } = this;
    const { id, version, dataVersion } = manifest;
    const folder = join(this.options.folder.pluginData, dataSet);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return {
      folder,
      settings: (scope) => this.settings.get(scope, manifest),
      secret: (scope, name) => this.settings.secret(scope, manifest, name),
      profile: async (scope) => (manifest.type === 'runtime' ? this.profile.tell(scope) : ''),
      store: new PluginStore(db, scopes, { id: dataSet, dataVersion }),
      files: new PluginFiles(db, scopes, this.options.folder.files, id),
      chats: new PluginChats(db, scopes, id),
      events: {
        emit: async (scope, name, data) => this.events.emitFrom(manifest, scope, name, data),
        on: async (name, handler) => this.events.on(dataSet, name, handler),
      },
      memories: (scope) => this.memories.forAgent(scope),
      act: <T extends Json>(
        scope: Scope,
        callId: Id,
        action: Action,
        run: (details: Json) => Promise<T>,
      ) => this.gate.act(id, scope, callId, action, run) as Promise<T>,
      manage: {
        plugins: async (scope) => {
          scopes.check(scope);
          return this.status().map((status) => {
            const found = this.options.packages.find((item) => item.manifest.id === status.id);
            return {
              id: status.id,
              type: status.type,
              version: found?.manifest.version ?? '',
              state: status.state,
            };
          });
        },
        activity: async (scope, filter) => this.activity.list(scopes.check(scope), filter),
        change: async (scope, change) => this.changes.ask(scope, change),
        pass: async (scope, agentId, task) => this.pass(scope, agentId, task),
      },
      log: (level, message, data) => this.log(level, `${id}@${version}`, message, data),
    };
  }

  /**
   * So that no plugin can use a tool or send a message without asking first, or spend past the
   * limit on AI requests.
   */
  private guard<T extends PluginType>(
    user: Manifest,
    used: Manifest,
    calls: Interfaces[T],
    signInId?: Id,
  ): Interfaces[T] {
    const act = (scope: Scope, callId: Id, action: Action, run: (details: Json) => Promise<Json>) =>
      this.gate.act(user.id, scope, callId, action, run);
    if (used.type === 'tools') {
      const tools = calls as Tools;
      const effectOf = (tool: string) => this.connections.effect(used.id, tool);
      const guarded: Tools = {
        ...tools,
        // Plugins see what the core takes each tool to do, not what the tool claims.
        list: async () =>
          Promise.all(
            (await tools.list()).map(async (info) => ({
              ...info,
              effect: await effectOf(info.name),
              untrusted: this.connections.untrusted(used.id, info.name),
            })),
          ),
        call: async (scope, call) => {
          const action: Action = {
            name: `${used.id}.${call.tool}`,
            effect: await effectOf(call.tool),
            summary: `Use "${call.tool}" from ${used.name}`,
            details: call.input ?? null,
            targets: {
              ...(signInId !== undefined && { account: [signInId] }),
              ...this.connections.targets(used.id, call.tool, call.input),
            },
          };
          return act(scope, call.id, action, (input) => tools.call(scope, { ...call, input }));
        },
      };
      return guarded as Interfaces[T];
    }
    if (used.type === 'channels') {
      const channel = calls as Channel;
      const guarded: Channel = {
        ...channel,
        send: async (scope, chatId, message, key) => {
          const action: Action = {
            name: `${used.id}.send`,
            effect: 'send',
            summary: `Send a message with ${used.name}`,
            details: { chatId, ...message },
            targets: { chat: [chatId] },
          };
          await act(scope, `${used.id}/${key}`, action, async (details) => {
            // Where it goes stays as it was, whatever else was changed.
            const changed = { ...(details as object), chatId: undefined } as unknown;
            await channel.send(scope, chatId, changed as typeof message, key);
            return null;
          });
        },
      };
      return guarded as Interfaces[T];
    }
    if (used.type === 'gateways') {
      const libraries = this.documents.beside(calls as Gateways);
      return this.chatFiles.beside(libraries) as Interfaces[T];
    }
    if (used.type === 'agents') {
      // A plugin may look. Only a person says what an agent is and what it may reach.
      const agents = calls as Agents;
      const no = async (): Promise<never> => {
        throw new PluginFailure('not_allowed', 'Only you can change your agents and skills.');
      };
      const guarded: Agents = {
        ...agents,
        create: no,
        update: no,
        delete: no,
        saveSkill: no,
        deleteSkill: no,
        import: no,
      };
      return guarded as Interfaces[T];
    }
    if (used.type === 'automation') {
      // A schedule starts agents on their own, so only a person makes one.
      const automation = calls as Automation;
      const no = async (): Promise<never> => {
        throw new PluginFailure('not_allowed', 'Only you can change your schedules.');
      };
      const guarded: Automation = { ...automation, save: no, delete: no, import: no };
      return guarded as Interfaces[T];
    }
    if (used.type === 'safety') {
      // A plugin may look, but only a person changes what agents may do.
      const safety = calls as Safety;
      const no = async (): Promise<never> => {
        throw new PluginFailure('not_allowed', 'Only you can change what agents may do.');
      };
      const guarded: Safety = {
        ...safety,
        decide: no,
        answer: no,
        saveRule: no,
        deleteRule: no,
        import: no,
      };
      return guarded as Interfaces[T];
    }
    if (used.type === 'memory') return this.memories.guard(calls as Memory) as Interfaces[T];
    if (used.type === 'models') {
      return this.costs.meter(used.id, calls as Models) as Interfaces[T];
    }
    return calls;
  }

  private async prepare(
    { name, dataVersion }: Manifest,
    plugin: Plugin,
    core: Core,
    dataSet: string,
  ): Promise<void> {
    const about = { id: dataSet, name, steps: plugin.migrations ?? [] };
    await moveData({ db: this.db, scopes: this.scopes }, about, core.store, dataVersion);
  }
}
