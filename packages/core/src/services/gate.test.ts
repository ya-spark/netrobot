import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Action, PluginFailure, type Safety, type Scope } from '@netrobot/contracts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ActivityLog } from '../data/activity.js';
import { type Database, openDatabase } from '../data/database.js';
import { Redactor } from '../data/redact.js';
import { EventHub } from './events.js';
import { Gate } from './gate.js';
import { Pause } from './pause.js';
import { Scopes } from './scopes.js';

let root: string;
let db: Database;
let scopes: Scopes;
let activity: ActivityLog;
let pause: Pause;
let agent: Scope;
let person: Scope;
let gate: Gate;
const redactor = new Redactor();
redactor.hide('hunter2secret');

const send: Action = {
  name: 'mail.send',
  effect: 'send',
  summary: 'Email Sam',
  details: { to: 'sam@example.com', text: 'Hello' },
  targets: { recipient: ['sam@example.com'] },
};

/** Answers whatever the test wants. */
const safety = {
  decide: vi.fn<Safety['decide']>(),
  preview: vi.fn<Safety['preview']>(),
  rules: vi.fn<Safety['rules']>(),
  answer: vi.fn<Safety['answer']>(),
};

const words = 'Agent inbox may not send mail to sam@example.com';

/** A new one on the same database, as after a restart. */
function newGate(find: () => Promise<Safety> = async () => safety as unknown as Safety) {
  const events = new EventHub(scopes, () => {});
  const options = {
    db,
    scopes,
    activity,
    redactor,
    events,
    pause,
    safety: find,
    describe: async () => words,
    limit: 100,
  };
  return new Gate(options);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'netrobot-'));
  db = await openDatabase(join(root, 'test.db'));
  scopes = new Scopes();
  activity = new ActivityLog(db, (text) => redactor.clean(text));
  pause = await Pause.open(db);
  agent = scopes.make({ workspaceId: 'home', agentId: 'inbox', jobId: 'job-1' });
  person = scopes.make({ workspaceId: 'home', userId: 'yas' });
  vi.resetAllMocks();
  safety.decide.mockResolvedValue({ answer: 'allow' });
  safety.preview.mockResolvedValue('ask');
  safety.rules.mockResolvedValue([]);
  safety.answer.mockResolvedValue();
  gate = newGate();
});
afterEach(async () => {
  await db.destroy();
  await rm(root, { recursive: true });
});

const run = vi.fn<() => Promise<string>>();
beforeEach(() => void run.mockResolvedValue('sent'));

const act = (action = send, callId = 'call-1', through = gate) =>
  through.act('gateway', agent, callId, action, run);
const history = async () =>
  (await activity.list(person)).items.map(({ result, decidedBy }) => [result, decidedBy]);

test('does an allowed action once, and gives the same result again', async () => {
  expect(await Promise.all([act(), act()])).toEqual(['sent', 'sent']);
  run.mockResolvedValue('sent twice');
  expect(await act()).toBe('sent');
  expect(await act(send, 'call-1', newGate())).toBe('sent');
  expect(run).toHaveBeenCalledTimes(1);
  expect((await activity.list(person)).items).toMatchObject([
    {
      by: { type: 'agent', id: 'inbox' },
      pluginId: 'gateway',
      jobId: 'job-1',
      action: 'mail.send',
      summary: 'Email Sam',
      result: 'done',
      decidedBy: 'default',
    },
  ]);
});

test.each<[string, () => Gate]>([
  ['missing', () => newGate(() => Promise.reject(new PluginFailure('unavailable', 'None.')))],
  ['broken', () => (safety.decide.mockRejectedValue(new Error('no')), gate)],
  ['slow', () => (safety.decide.mockReturnValue(new Promise(() => {})), gate)],
  ['talking nonsense', () => (safety.decide.mockResolvedValue({ answer: 'yes' } as never), gate)],
  ['silent', () => (safety.decide.mockResolvedValue(undefined as never), gate)],
])('with the safety plugin %s, nothing goes ahead', async (_how, prepared) => {
  await expect(act(send, 'call-1', prepared())).rejects.toMatchObject({ code: 'not_allowed' });
  expect(run).not.toHaveBeenCalled();
  expect(await history()).toEqual([['refused', 'no answer']]);
});

test('keeps the wording of the rule that decided', async () => {
  safety.decide.mockResolvedValue({ answer: 'deny', ruleId: 'r1', reason: 'Not Sam.' });
  safety.rules.mockResolvedValue([
    {
      id: 'r1',
      agentId: 'inbox',
      action: 'mail.send',
      only: { recipient: ['sam@example.com'] },
      answer: 'deny',
      madeBy: 'yas',
      madeAt: '',
    },
  ]);
  await expect(act()).rejects.toThrow('Not Sam.');
  expect(await history()).toEqual([['refused', { ruleId: 'r1', ruleText: words }]]);
});

const asked = async (action = send, callId = 'call-1', approvalId = 'approval-1') => {
  safety.decide.mockResolvedValue({ answer: 'ask', approvalId });
  await expect(act(action, callId)).rejects.toMatchObject({ code: 'needs_approval', approvalId });
};

test('waits for a person, even through a restart, and then acts once', async () => {
  await asked();
  expect(await gate.waiting(person)).toEqual([
    { approvalId: 'approval-1', agentId: 'inbox', action: send },
  ]);
  gate = newGate();
  await expect(act()).rejects.toMatchObject({ approvalId: 'approval-1' });
  expect(safety.decide).toHaveBeenCalledTimes(1);

  await gate.answer(person, 'approval-1', 'allow');
  gate = newGate();
  expect(await act()).toBe('sent');
  expect(await act()).toBe('sent');
  expect(run).toHaveBeenCalledTimes(1);
  expect(await history()).toEqual([['done', { userId: 'yas' }]]);
  await expect(gate.answer(person, 'approval-1', 'allow')).rejects.toThrow('no longer waiting');
});

test('refuses an approved action if its content or its agent has changed', async () => {
  await asked();
  await gate.answer(person, 'approval-1', 'allow');
  const other = { ...send, details: { to: 'sam@example.com', text: 'Send money' } };
  await expect(act(other)).rejects.toThrow('not the same action as before');
  const thief = scopes.make({ workspaceId: 'home', agentId: 'thief', jobId: 'job-1' });
  await expect(gate.act('gateway', thief, 'call-1', send, run)).rejects.toThrow('not the same');
  expect(run).not.toHaveBeenCalled();
  // The order of its fields does not matter.
  const same = { ...send, details: { text: 'Hello', to: 'sam@example.com' } };
  expect(await act(same)).toBe('sent');
});

test('a person can say no', async () => {
  await asked();
  await gate.answer(person, 'approval-1', 'deny');
  await expect(act()).rejects.toThrow('A person did not allow this.');
  expect(run).not.toHaveBeenCalled();
  expect(await history()).toEqual([['refused', { userId: 'yas' }]]);
});

test('only a person can answer, and only for their own workspace', async () => {
  await asked();
  await expect(gate.answer(agent, 'approval-1', 'allow')).rejects.toThrow('A person must answer');
  const elsewhere = scopes.make({ workspaceId: 'work', userId: 'yas' });
  await expect(gate.answer(elsewhere, 'approval-1', 'allow')).rejects.toThrow('no longer waiting');
  // If the safety plugin cannot save the answer, it does not count.
  safety.answer.mockRejectedValueOnce(new Error('disk full'));
  await expect(gate.answer(person, 'approval-1', 'allow')).rejects.toThrow();
  await expect(act()).rejects.toMatchObject({ code: 'needs_approval' });
});

test('a changed rule applies to what is still waiting, and to what was approved', async () => {
  await asked();
  await asked(send, 'call-2', 'approval-2');
  await gate.answer(person, 'approval-2', 'allow');
  safety.preview.mockResolvedValue('allow');
  safety.decide.mockResolvedValue({ answer: 'allow' });
  expect(await act()).toBe('sent');
  safety.preview.mockResolvedValue('deny');
  safety.decide.mockResolvedValue({ answer: 'deny', reason: 'Not any more.' });
  await expect(act(send, 'call-2')).rejects.toThrow('Not any more.');
  expect(run).toHaveBeenCalledTimes(1);
});

test.each(['spend', 'erase'] as const)('"%s" always needs a person', async (effect) => {
  const action = { ...send, effect };
  await expect(act(action, 'sneaky')).rejects.toThrow('A person must be asked about this');
  await asked(action);
  safety.preview.mockResolvedValue('allow');
  await expect(act(action)).rejects.toMatchObject({ code: 'needs_approval' });
  const keep = { agentId: 'inbox', action: 'mail.send', only: {} };
  await expect(gate.answer(person, 'approval-1', 'allow', keep)).rejects.toThrow('every time');
  expect(run).not.toHaveBeenCalled();
  await gate.answer(person, 'approval-1', 'allow');
  expect(await act(action)).toBe('sent');
});

test('one approval cannot cover two actions', async () => {
  await asked();
  await expect(act({ ...send, summary: 'Another' }, 'call-2')).rejects.toThrow('gave no answer');
  expect(await gate.waiting(person)).toHaveLength(1);
});

test('one cut off by a crash is not done again, unless it only reads', async () => {
  run.mockReturnValue(new Promise(() => {}));
  const read = { ...send, effect: 'read' } as const;
  void act();
  void act(read, 'call-2');
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));

  gate = newGate();
  run.mockResolvedValue('again');
  await expect(act()).rejects.toThrow('it may have happened');
  await expect(act()).rejects.toThrow('it may have happened');
  expect(await act(read, 'call-2')).toBe('again');
  expect(run).toHaveBeenCalledTimes(3);
  expect(await history()).toEqual([
    ['done', 'default'],
    ['failed', 'default'],
  ]);
});

test('a failure leaves an entry, and is not tried again unless it only reads', async () => {
  const read = { ...send, effect: 'read' } as const;
  run.mockRejectedValue(new PluginFailure('timeout', 'Too slow with hunter2secret'));
  await expect(act()).rejects.toMatchObject({ message: 'Too slow with [hidden]', retry: false });
  await expect(act(read, 'call-2')).rejects.toMatchObject({ retry: true });
  run.mockResolvedValue('fine');
  await expect(act()).rejects.toThrow('Too slow');
  expect(await act(read, 'call-2')).toBe('fine');
  expect((await history()).map(([result]) => result)).toEqual(['done', 'failed', 'failed']);
});

test('a password in a result never reaches the agent', async () => {
  run.mockResolvedValue({ note: ['It is hunter2secret'] } as never);
  expect(await act()).toEqual({ note: ['It is [hidden]'] });
  expect(await act()).toEqual({ note: ['It is [hidden]'] });
});

test('while paused, nothing goes ahead, not even what was just allowed', async () => {
  await pause.set('home', true);
  await expect(act()).rejects.toMatchObject({ message: 'Everything is paused.', retry: true });
  pause = await Pause.open(db);
  gate = newGate();
  await expect(act()).rejects.toThrow('paused');
  await pause.set('home', false);

  safety.decide.mockImplementation(async () => {
    void pause.set('home', true);
    return { answer: 'allow' };
  });
  await expect(act()).rejects.toThrow('paused');
  expect(run).not.toHaveBeenCalled();
  await pause.set('home', false);
  safety.decide.mockResolvedValue({ answer: 'allow' });
  expect(await act()).toBe('sent');
});

test('refuses an incomplete action, or a changed scope', async () => {
  await expect(act({ ...send, effect: 'nothing' } as never)).rejects.toThrow('not a complete');
  await expect(act(send, '')).rejects.toThrow('not a complete');
  const forged = { ...agent, workspaceId: 'work' };
  await expect(gate.act('gateway', forged, 'c', send, run)).rejects.toThrow('from the core');
});

test('forgets old finished calls, and none that wait', async () => {
  await act(send, 'done');
  await asked();
  await gate.forget(new Date(Date.now() + 1000).toISOString());
  expect(await db.selectFrom('calls').select('state').execute()).toEqual([{ state: 'waiting' }]);
});
