import type { Json } from '@netro-runtime/contracts';
import type { WorkflowStep, WorkflowTest } from '@netrobot/api';

/** A step in the designer. It always says what comes after it. */
export type Step = WorkflowStep & { id: string };
export type Side = 'next' | 'yes' | 'no';
export type Kind = WorkflowStep['type'];
export const end = 'end';

export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');

export const sidesOf = ({ type }: Pick<Step, 'type'>): Side[] =>
  type === 'if' ? ['yes', 'no'] : ['next'];

export const after = (step: Step, side: Side): string =>
  (step.type === 'if' && side !== 'next' ? step[side] : step.next) ?? end;

const lead = (step: Step, side: Side, to: string): Step => ({ ...step, [side]: to }) as Step;

/** Every step with an id, and with lines that are only implied in a workflow that is a list. */
export function drawn(steps: WorkflowStep[]): Step[] {
  const ids = steps.map(({ id }) => id ?? newId());
  return steps.map((step, at) => {
    let full = { ...step, id: ids[at]! } as Step;
    for (const side of sidesOf(full)) {
      const to = step.type === 'if' && side !== 'next' ? step[side] : step.next;
      if (to === undefined) full = lead(full, side, ids[at + 1] ?? end);
    }
    return full;
  });
}

/** Whether a run that is at one step can come to the other. */
export function reaches(steps: Step[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const look = (id: string): boolean => {
    if (id === to) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const step = steps.find((one) => one.id === id);
    return step !== undefined && sidesOf(step).some((side) => look(after(step, side)));
  };
  return look(from);
}

const inText = (text: string, change: (n: number) => string) =>
  text.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => `{{${change(Number(n))}}}`);

function inAll(value: Json, change: (n: number) => string): Json {
  if (typeof value === 'string') return inText(value, change);
  if (Array.isArray(value)) return value.map((item) => inAll(item, change));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inAll(item, change)]));
}

function renumber(step: Step, change: (n: number) => string): Step {
  if (step.type === 'tool') {
    return { ...step, input: inAll(step.input, change) as { [name: string]: Json } };
  }
  if (step.type !== 'if') return { ...step, text: inText(step.text, change) };
  const { test } = step;
  const text = inText(test.text, change);
  return {
    ...step,
    test:
      test.by === 'agent'
        ? { ...test, text }
        : { ...test, text, value: inText(test.value, change) },
  };
}

/**
 * Puts the steps in the order they run in, the first one first, as their numbers come from it.
 * The words that stand for the result of a step, such as {{2}}, go on meaning the same step.
 */
export function settled(before: Step[], now: Step[], first = now[0]?.id): Step[] {
  const order: Step[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    const step = now.find((one) => one.id === id);
    if (!step || seen.has(id)) return;
    seen.add(id);
    for (const side of sidesOf(step).reverse()) visit(after(step, side));
    order.unshift(step);
  };
  if (first) visit(first);
  const all = [...order, ...now.filter(({ id }) => !seen.has(id))];
  return all.map((step) =>
    renumber(step, (n) => {
      const id = before[n - 1]?.id;
      const at = all.findIndex((one) => one.id === id);
      return at === -1 ? 'before' : String(at + 1);
    }),
  );
}

/** The steps that no line leads to, so that they never run. */
export const loose = (steps: Step[]) =>
  steps.filter(({ id }) => steps[0] && !reaches(steps, steps[0].id, id)).map(({ id }) => id);

/** Draws a line. One that would lead back to an earlier step changes nothing. */
export function connect(steps: Step[], from: string, side: Side, to: string): Step[] {
  if (to !== end && reaches(steps, to, from)) return steps;
  return settled(
    steps,
    steps.map((step) => (step.id === from ? lead(step, side, to) : step)),
  );
}

export const wide = 240;
export const down = 140;
const across = wide + 40;

/** Where each step is, if the person has not moved any: one row below the other. */
export function layout(steps: Step[]): Map<string, { x: number; y: number }> {
  const row = new Map<string, number>();
  const wish = new Map<string, number[]>();
  const placed = new Map<string, { x: number; y: number }>();
  for (const step of steps) {
    const own = row.get(step.id) ?? 0;
    row.set(step.id, own);
    for (const side of sidesOf(step)) {
      const to = after(step, side);
      row.set(to, Math.max(row.get(to) ?? 0, own + 1));
    }
  }
  const last = Math.max(0, ...steps.map(({ id }) => row.get(id)!));
  for (let at = 0; at <= last; at++) {
    const here = steps
      .filter(({ id }) => row.get(id) === at)
      .map((step) => {
        const from = wish.get(step.id) ?? [0];
        return { step, x: from.reduce((sum, x) => sum + x, 0) / from.length };
      })
      .sort((a, b) => a.x - b.x);
    const middle = here.reduce((sum, { x }) => sum + x, 0) / (here.length || 1);
    here.forEach((one, n) => {
      const left = here[n - 1];
      if (left) one.x = Math.max(one.x, left.x + across);
    });
    const shift = middle - here.reduce((sum, { x }) => sum + x, 0) / (here.length || 1);
    for (const { step, x } of here) {
      placed.set(step.id, { x: x + shift, y: at * down });
      for (const side of sidesOf(step)) {
        const to = after(step, side);
        const aside = side === 'next' ? 0 : ((side === 'yes' ? -1 : 1) * across) / 2;
        wish.set(to, [...(wish.get(to) ?? []), x + shift + aside]);
      }
    }
  }
  return placed;
}

export const isMoved = (steps: Step[]) => steps.some(({ at }) => at !== undefined);

/** Where everything is drawn, with the places the person chose. */
export function places(steps: Step[]) {
  const auto = layout(steps);
  const all = new Map(steps.map(({ id, at }) => [id, at ?? auto.get(id)!]));
  const top = steps[0] ? all.get(steps[0].id)! : { x: 0, y: down };
  const y = Math.max(top.y, ...[...all.values()].map((place) => place.y));
  return {
    steps: all,
    start: { x: top.x, y: top.y - down },
    end: { x: top.x, y: steps.length === 0 ? down : y + down },
  };
}

/** Keeps every step where it is drawn now. */
export function fixed(steps: Step[]): Step[] {
  const now = places(steps).steps;
  return steps.map((step) => ({ ...step, at: now.get(step.id)! }));
}

/** Without places, so that they are worked out again. */
export const tidied = (steps: Step[]): Step[] => steps.map(({ at: _, ...step }) => step as Step);

/** Puts a step on a line, or at the very start. The others make room for it. */
export function insert(steps: Step[], step: Step, on?: { from: string; side: Side }): Step[] {
  const from = steps.find(({ id }) => id === on?.from);
  const to = from ? after(from, on!.side) : (steps[0]?.id ?? end);
  let added = lead(step, sidesOf(step)[0]!, to);
  if (step.type === 'if') added = lead(added, 'no', end);
  let room = steps;
  if (isMoved(steps)) {
    const now = places(steps);
    const above = from ? now.steps.get(from.id)! : now.start;
    const y = above.y + down;
    // Only if something is in the way.
    const isTaken = [...now.steps.values()].some(
      (place) => Math.abs(place.y - y) < down * 0.8 && Math.abs(place.x - above.x) < wide,
    );
    added = { ...added, at: { x: above.x, y } };
    room = fixed(steps).map((one) =>
      isTaken && one.at!.y >= y - 1 ? { ...one, at: { x: one.at!.x, y: one.at!.y + down } } : one,
    );
  }
  const next = room.map((one) => (one.id === from?.id ? lead(one, on!.side, step.id) : one));
  return settled(steps, [...next, added], from ? steps[0]!.id : step.id);
}

/** What led to it leads to what came after it. */
export function remove(steps: Step[], id: string): Step[] {
  const gone = steps.find((step) => step.id === id);
  if (!gone) return steps;
  const to = after(gone, sidesOf(gone)[0]!);
  const left = steps
    .filter((step) => step !== gone)
    .map((step) =>
      sidesOf(step).reduce(
        (one, side) => (after(one, side) === id ? lead(one, side, to) : one),
        step,
      ),
    );
  const first = steps[0] === gone ? to : steps[0]!.id;
  return settled(steps, left, left.some((step) => step.id === first) ? first : left[0]?.id);
}

export function fresh(type: Kind, agentId: string): Step {
  const id = newId();
  if (type === 'tool') return { id, type, agentId, tool: '', input: {} };
  if (type === 'if') return { id, type, test: { by: 'agent', agentId, text: '' } };
  return type === 'agent' ? { id, type, agentId, text: '' } : { id, type, text: '' };
}

const isFull = (test: WorkflowTest) =>
  test.text.trim() !== '' &&
  (test.by === 'agent' || test.is === 'empty' || test.value.trim() !== '');

/** Whether everything it needs was filled in. */
export function isReady(step: WorkflowStep): boolean {
  if (step.type === 'tool') return step.tool !== '';
  return step.type === 'if' ? isFull(step.test) : step.text.trim() !== '';
}
