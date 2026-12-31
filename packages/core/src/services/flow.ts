import type { Workflow, WorkflowRun, WorkflowStep, WorkflowStepRun } from '@netrobot/api';

type Passed = Pick<WorkflowRun, 'input' | 'steps'>;

/** The step after this one. None means that the workflow ends there. */
function after(steps: WorkflowStep[], at: number, yes?: boolean): number | undefined {
  const step = steps[at]!;
  const to = step.type === 'if' ? (yes ? step.yes : step.no) : step.next;
  // Without lines between them, steps follow each other.
  const next = to === undefined ? at + 1 : steps.findIndex(({ id }) => id === to);
  return next > at && next < steps.length ? next : undefined;
}

/** The steps a run went through, in order. The last is where it is, unless it is done too. */
export function route({ steps }: Pick<WorkflowRun, 'steps'>): number[] {
  const all = steps.map(({ step }) => step);
  const gone: number[] = [];
  let at: number | undefined = steps.length > 0 ? 0 : undefined;
  while (at !== undefined) {
    gone.push(at);
    const { state, yes }: WorkflowStepRun = steps[at]!;
    at = state === 'done' ? after(all, at, yes) : undefined;
  }
  return gone;
}

/** What the step that ran before this one gave, or what the workflow was started with. */
export function given(run: Passed, at: number): string | undefined {
  const gone = route(run);
  const before = gone[gone.indexOf(at) - 1];
  return before === undefined ? run.input : run.steps[before]!.output;
}

/** What earlier steps gave, by the words that stand for them. */
export function fill(text: string, run: Passed, at: number): string {
  return text.replace(/\{\{\s*(before|start|\d+)\s*\}\}/g, (_, name: string) => {
    if (name === 'start') return run.input ?? '';
    if (name === 'before') return given(run, at) ?? '';
    const step = Number(name) - 1;
    return step === at ? '' : (run.steps[step]?.output ?? '');
  });
}

/** What makes the lines between steps impossible, in words for the person. */
export function wrongIn(steps: Workflow['steps']): string | undefined {
  const ids = steps.flatMap(({ id }) => id ?? []);
  if (new Set(ids).size !== ids.length) return 'Two steps have the same id.';
  for (const [at, step] of steps.entries()) {
    const targets = step.type === 'if' ? [step.yes, step.no] : [step.next];
    for (const to of targets) {
      if (to !== undefined && to !== 'end') {
        const found = steps.findIndex(({ id }) => id === to);
        if (found === -1) return `Step ${at + 1} leads to a step that is not there.`;
        // Each step runs once at most, so that no run can go on for ever.
        if (found <= at) return `Step ${at + 1} cannot lead back to an earlier step.`;
      }
    }
  }
  return undefined;
}

/** What still has to be filled in before a step can run. */
export function missingIn(step: WorkflowStep): string | undefined {
  if (step.type === 'approval') return step.text.trim() ? undefined : 'the question';
  if (step.type === 'if') {
    const { test } = step;
    if (test.by === 'agent') {
      if (!test.text.trim()) return 'what to check';
      return test.agentId ? undefined : 'the agent';
    }
    if (!test.text.trim()) return 'what to check';
    return test.is === 'empty' || test.value.trim() ? undefined : 'what to compare it with';
  }
  if (!step.agentId) return 'the agent';
  if (step.type === 'tool') return step.tool ? undefined : 'the tool';
  return step.text.trim() ? undefined : 'the task';
}

/** Whether something is still open: a step that is not filled in, or one that no line leads to. */
export function isDraft(steps: Workflow['steps']): boolean {
  const reached = new Set([0]);
  for (const at of steps.keys()) {
    if (!reached.has(at)) return true;
    for (const yes of [true, false]) {
      const next = after(steps, at, yes);
      if (next !== undefined) reached.add(next);
    }
  }
  return steps.length === 0 || steps.some((step) => missingIn(step) !== undefined);
}

const number = (text: string) => {
  const found = /-?\d[\d,]*(\.\d+)?/.exec(text)?.[0].replaceAll(',', '');
  return found === undefined ? undefined : Number(found);
};

/** Compares words, as it was written, without any AI. */
export function compare(
  is: 'has' | 'same' | 'more' | 'less' | 'empty',
  text: string,
  value: string,
): boolean {
  const [a, b] = [text.trim().toLowerCase(), value.trim().toLowerCase()];
  if (is === 'has') return b !== '' && a.includes(b);
  if (is === 'same') return a === b;
  if (is === 'empty') return a === '';
  const [left, right] = [number(a), number(b)];
  if (left === undefined || right === undefined) return false;
  return is === 'more' ? left > right : left < right;
}
