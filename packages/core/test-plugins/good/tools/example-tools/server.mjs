import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';

const server = new McpServer({ name: 'example', version: '1.0.0' });
const text = (value) => ({ content: [{ type: 'text', text: String(value) }] });

server.registerTool(
  'echo',
  {
    description: 'Gives back what it is given',
    inputSchema: z.object({ text: z.string() }),
    annotations: { readOnlyHint: true },
  },
  (input) => text(input.text),
);
server.registerTool('account', { description: 'Who is signed in' }, () =>
  text(process.env.ACCOUNT),
);
server.registerTool('secrets', { description: 'What it can see' }, () =>
  text(Object.keys(process.env).join(' ')),
);
server.registerTool('crash', { description: 'Stops at once' }, () => process.exit(1));
server.registerTool('fail', { description: 'Never works' }, () => ({
  ...text('The city is not known.'),
  isError: true,
}));

await server.connect(new StdioServerTransport());
