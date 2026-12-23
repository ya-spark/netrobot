import {
  groupName,
  groupsForModel,
  type Job,
  type Json,
  type Memory,
  type MemoryItem,
  type MemoryPlace,
  type ModelToolCall,
  placeIn,
  placesLine,
  type Scope,
  type ToolInfo,
  usualMemory,
} from '@netrobot/contracts';
import type { Core } from '../index.js';
import type { Run } from './tools.js';

const save = 'save_memory';
const forget = 'forget_memory';
const longest = 500;

const text = (description: string) => ({ type: 'string', description });

const tools = (places: MemoryPlace[]): ToolInfo[] => [
  {
    name: save,
    description:
      'Saves one lasting fact for every later chat. Use it whenever the user asks you to remember something, and only then. Call it once for each fact, so that none is lost. Never save a password or key.',
    input: {
      type: 'object',
      properties: {
        text: text(
          'One short sentence that makes sense by itself. Write "The user", never "I" or "my", such as "The user\'s name is Bob".',
        ),
        memory: {
          type: 'string',
          enum: [...new Set(places.map((place) => place.name))],
          description: `Leave out, for "${usualMemory(places).name}". Give another only if the user names it, or the fact is only about it.`,
        },
        group: text(
          'What it is about, in one or two words, such as "Family", "Work" or "Food". Use "About the user" for who the user is and what they like or prefer. Use a group there already if it fits, and never the name of a memory.',
        ),
        replaces: text('The memory this corrects, word for word. Leave out if there is none.'),
        sensitive: {
          type: 'boolean',
          description: 'True for health, money, identity numbers, religion, politics or the like.',
        },
      },
      required: ['text', 'group'],
    },
    effect: 'change',
  },
  {
    name: forget,
    description:
      'Deletes one thing you remember. Use it only when the user asks you to forget something.',
    input: {
      type: 'object',
      properties: { text: text('The memory to delete, word for word.') },
      required: ['text'],
    },
    effect: 'change',
  },
];

/** The groups that memories are sorted into so far. */
export async function memoryGroups(memory: Memory, scope: Scope): Promise<string[]> {
  const groups = new Set<string>();
  let after: string | undefined;
  do {
    const page = await memory.list(scope, after === undefined ? {} : { after });
    for (const { group } of page.items) if (group) groups.add(group);
    after = page.next;
  } while (after !== undefined);
  return [...groups];
}

/** Without these, a model guesses that it forgets everything when a chat ends. */
const memoryRules = `You have a memory that lasts from one chat to the next. The user can see and change it on the Memory screen.
When the user asks you to remember something, call ${save}, and say it is saved only once the tool says so. To forget something, call ${forget}. Never say that you cannot save things, whatever was said earlier in the chat.`;

/** What the agent is told about its memories. */
export async function aboutMemory(core: Core, scope: Scope, job: Job): Promise<string[]> {
  const places = await usable({ core, scope, job });
  if (places.length === 0) return [];
  // Only a help with choosing one, so the job goes on without it.
  const groups = await memoryGroups(await core.use('memory'), scope).catch(() => []);
  return [
    memoryRules,
    `${placesLine(places, job.agentId)}\nUse "${usualMemory(places).name}", unless the user names another or it is only about another.`,
    `Memories are in these groups: ${groupsForModel(groups)}.`,
  ];
}

/** Only for the person's own messages, so that nobody else decides what is remembered. */
async function usable({ core, scope, job }: Pick<Run, 'core' | 'scope' | 'job'>) {
  if (job.from.type !== 'person') return [];
  return (await core.use('memory').catch(() => undefined)) ? core.memories(scope) : [];
}

export async function memoryTools(run: Run): Promise<ToolInfo[]> {
  const places = await usable(run);
  return places.length > 0 ? tools(places) : [];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Does what one of the memory tools was asked for. */
export async function useMemory(run: Run, { name, input }: ModelToolCall): Promise<Json> {
  const { core, scope, job } = run;
  const given = (input ?? {}) as Record<string, unknown>;
  const wanted = typeof given['text'] === 'string' ? given['text'].trim() : '';
  if (wanted === '') return { error: 'Give "text".' };
  if (wanted.length > longest) return { error: `Use at most ${longest} characters.` };
  const memory = await core.use('memory');
  const find = async (about: string) => {
    const close = await memory.recall(scope, about, 20);
    return { close, found: close.find((item) => same(item.text, about)) };
  };
  const missing = (close: MemoryItem[]) => ({
    error: 'Nothing is remembered in those words. Use the exact words of one of these.',
    remembered: close.map((item) => item.text),
  });

  const { close, found } = await find(wanted);
  if (name === forget) {
    if (!found) return missing(close);
    await memory.delete(scope, found.id);
    return { forgotten: found.text };
  }

  // Also when this is tried again after a restart.
  if (found) return { saved: found.text };
  let before: MemoryItem | undefined;
  if (typeof given['replaces'] === 'string' && given['replaces'].trim() !== '') {
    const old = await find(given['replaces']);
    if (!old.found) return missing(old.close);
    before = old.found;
  }
  const places = await core.memories(scope);
  const named = places.find((place) => same(place.name, String(given['memory'] ?? '')));
  if (!named && given['memory'] !== undefined && !before) {
    return { error: `Choose a memory: ${places.map((place) => place.name).join(', ')}.` };
  }
  const place = named ?? usualMemory(places);
  // Some models give the memory's name again, which would sort nothing.
  const group = places.some((one) => same(one.name, String(given['group'] ?? '')))
    ? undefined
    : groupName(given['group'], await memoryGroups(memory, scope), before ?? placeIn(place));
  const item = await memory.save(scope, {
    text: wanted,
    // A correction stays where the memory it corrects is, for all who use that one.
    ...(before ? { layer: before.layer, ownerId: before.ownerId } : placeIn(place)),
    source: { type: 'chat', id: `${job.agentId}/${job.chatId}` },
    sensitive: given['sensitive'] === true,
    ...(group !== undefined && { group }),
    ...(before && { corrects: before.id }),
  });
  return { saved: item.text, ...(!before && { in: place.name }) };
}
