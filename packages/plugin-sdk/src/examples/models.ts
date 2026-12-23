import { setTimeout as sleep } from 'node:timers/promises';
import type { ModelPart, Models } from '../index.js';
import { healthy, PluginFailure } from '../index.js';

/**
 * An AI model with fixed replies, so that everything else can be tested without AI. It says back
 * what it was told, and follows three orders:
 *
 * - "use look, send" asks for those tools, all at once
 * - "slowly" before anything makes it take its time
 * - "break" makes it fail, as when the provider is down
 */
export function exampleModels(): Models {
  return {
    ...healthy,
    list: async (_scope) => [
      { id: 'echo', name: 'Echo', local: true, tools: true, contextTokens: 100_000 },
    ],
    async *run(_scope, { model, messages }): AsyncIterable<ModelPart> {
      if (model !== 'echo') throw new PluginFailure('not_found', `There is no model "${model}".`);
      const asked = messages.findLast(({ role }) => role === 'user')?.text ?? '';
      const slow = asked.startsWith('slowly ');
      const order = slow ? asked.slice('slowly '.length) : asked;
      if (order === 'break') throw new PluginFailure('unavailable', 'The AI is not available.');

      const inputTokens = Math.max(
        1,
        messages.reduce((sum, { text }) => sum + text.length, 0),
      );
      if (order.startsWith('use ') && messages.at(-1)?.role === 'user') {
        if (slow) await sleep(50);
        const names = order.slice('use '.length).split(', ');
        for (const [i, name] of names.entries()) {
          yield { type: 'tool', call: { id: `${messages.length}-${i}`, name, input: { n: i } } };
        }
        yield { type: 'end', reason: 'tool', inputTokens, outputTokens: names.length };
        return;
      }
      const words = `You said: ${asked}`.split(/(?<= )/);
      for (const text of words) {
        if (slow) await sleep(5);
        yield { type: 'text', text };
      }
      yield { type: 'end', reason: 'done', inputTokens, outputTokens: words.length };
    },
  };
}
