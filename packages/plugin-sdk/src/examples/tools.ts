import type { Tools } from '../index.js';
import { healthy, PluginFailure } from '../index.js';

/** One tool that gives back what it is given. A real tool plugin is an MCP server. */
export function exampleTools(): Tools {
  return {
    ...healthy,
    list: async () => [
      {
        name: 'echo',
        description: 'Gives back what it is given',
        input: { type: 'object' },
        effect: 'read',
      },
    ],
    async call(_scope, { tool, input }) {
      if (tool !== 'echo') throw new PluginFailure('not_found', `There is no tool "${tool}".`);
      return input;
    },
  };
}
