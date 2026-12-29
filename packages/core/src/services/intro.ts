import { type Id, PluginFailure, type Scope } from '@netrobot/contracts';
import type { IntroStep } from '@netrobot/contracts/api';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { CoreChats } from './chats.js';
import type { MainAgent } from './main-agent.js';
import type { ProfileChange, ProfileService } from './profile.js';
import type { Scopes } from './scopes.js';

const option = 'intro';
/** Without `step` it is over. */
type State = { chatId?: Id; step?: number };

interface Question {
  ask: (name: string) => string;
  choices?: (name: string) => IntroStep['choices'];
  /** True where only one of the choices will do. */
  only?: true;
  change: (answer: string) => ProfileChange;
}

const questions: Question[] = [
  {
    ask: (name) =>
      `Hello, I am ${name}. May I ask you five short questions? You can skip any of them, and change your answers later on the Profile screen.\n\nWhat should I call you, and what do you do?`,
    change: (about) => ({ about }),
  },
  {
    ask: () => 'What name should I go by?',
    choices: (name) => [{ label: `Keep ${name}`, answer: name }],
    change: (name) => ({ name }),
  },
  {
    ask: () => 'How should I talk to you? Choose one, or say it in your own words.',
    choices: () => [
      { label: 'Short and direct', answer: 'Short and direct' },
      { label: 'Warm and chatty', answer: 'Warm and chatty' },
    ],
    change: (personality) => ({ personality }),
  },
  {
    ask: () =>
      'What should I never do without asking you? These become my rules. The Permissions screen still sets what I am able to do at all.',
    change: (rules) => ({ rules: `Never do this without asking me first: ${rules}` }),
  },
  {
    ask: () =>
      'Last one. Should I write you a summary every morning? NetroBot has to be running at that time.',
    choices: () => [
      { label: 'At 7:00', answer: '07:00' },
      { label: 'At 8:00', answer: '08:00' },
      { label: 'At 9:00', answer: '09:00' },
      { label: 'No, thank you', answer: 'no' },
    ],
    only: true,
    change: (at) => ({ checkIn: at === 'no' ? null : at }),
  },
];

export interface IntroOptions {
  db: Database;
  scopes: Scopes;
  chats: CoreChats;
  main: () => MainAgent;
  profile: ProfileService;
}

/**
 * The first chat, in which the main assistant asks who the person is. It asks no AI model, so it
 * is free and works the same with every one.
 */
export class Intro {
  constructor(private readonly options: IntroOptions) {}

  /** Whether the person has neither had the first chat nor said no to it. */
  async open(scope: Scope): Promise<boolean> {
    const state = await this.state(this.person(scope));
    return state === undefined || state.step !== undefined;
  }

  /** Starts it, or gives back the chat it is already in. */
  async start(scope: Scope): Promise<{ agentId: Id; chatId: Id }> {
    const workspaceId = this.person(scope);
    const { chats, db, main, profile } = this.options;
    const { name } = await profile.get(scope);
    const agentId = await main().id(workspaceId);
    if (agentId === undefined || name === '') {
      throw new PluginFailure('not_found', 'The main assistant was deleted.');
    }
    const before = await this.state(workspaceId);
    if (before?.step !== undefined && before.chatId && (await chats.get(scope, before.chatId))) {
      return { agentId, chatId: before.chatId };
    }
    const { id: chatId } = await chats.create(scope, { agentId, title: 'Hello' });
    await this.say(scope, chatId, 'agent', questions[0]!.ask(name), 'intro/0');
    await setOption(db, workspaceId, option, { chatId, step: 0 });
    return { agentId, chatId };
  }

  /** What is being asked in a chat, if anything. */
  async step(scope: Scope, chatId: Id): Promise<IntroStep | undefined> {
    const state = await this.state(this.person(scope));
    if (state?.step === undefined || state.chatId !== chatId) return undefined;
    const { choices, only } = questions[state.step]!;
    const { name } = await this.options.profile.get(scope);
    return {
      step: state.step,
      of: questions.length,
      choices: choices?.(name) ?? [],
      only: only === true,
    };
  }

  /** Saves an answer and asks the next question. Without an answer, the question is skipped. */
  async answer(scope: Scope, step: number, answer: string | null, timeZone: string) {
    const workspaceId = this.person(scope);
    const state = await this.state(workspaceId);
    // Pressed twice, or in another window.
    if (state?.step !== step || !state.chatId) return;
    const { chatId } = state;
    const { profile, db } = this.options;
    const question = questions[step]!;
    const text = answer?.trim() ?? '';
    const { name } = await profile.get(scope);
    const choice = question.choices?.(name).find((item) => item.answer === text);
    if (text !== '') {
      if (question.only && !choice) throw new PluginFailure('invalid', 'Choose one of these.');
      await profile.save(scope, question.change(text), timeZone);
    }
    await this.say(
      scope,
      chatId,
      'user',
      text ? (choice?.label ?? text) : 'Skip',
      `intro/${step}/answer`,
    );
    const next = questions[step + 1];
    await this.say(
      scope,
      chatId,
      'agent',
      next ? next.ask(name) : 'Thank you, that is all. What would you like help with first?',
      `intro/${step + 1}`,
    );
    await setOption(db, workspaceId, option, next ? { chatId, step: step + 1 } : {});
  }

  /** Ends it, or says no to it before it began. */
  async skip(scope: Scope): Promise<void> {
    const workspaceId = this.person(scope);
    const state = await this.state(workspaceId);
    await setOption(this.options.db, workspaceId, option, {});
    if (state?.step === undefined || !state.chatId) return;
    if (!(await this.options.chats.get(scope, state.chatId))) return;
    const text =
      'No problem. You can fill in the Profile screen whenever you like. What would you like help with first?';
    await this.say(scope, state.chatId, 'agent', text, 'intro/skipped');
  }

  private say(scope: Scope, chatId: Id, from: 'user' | 'agent', text: string, key: string) {
    return this.options.chats.add(scope, { chatId, from, text }, key);
  }

  private state(workspaceId: Id): Promise<State | undefined> {
    return getOption<State>(this.options.db, workspaceId, option);
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.options.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'Only you can answer these questions.');
    }
    return workspaceId;
  }
}
