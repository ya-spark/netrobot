import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { readPage } from './pages.js';
import { searchWeb } from './search.js';

const server = new McpServer({ name: 'web', version: '1.0.0' });
const answer = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

server.registerTool(
  'search_web',
  {
    description: 'Searches the web. Name the links you used in your answer.',
    inputSchema: z.object({ query: z.string().min(1).max(400) }),
  },
  async ({ query }) => answer(await searchWeb(query, process.env.TAVILY_API_KEY)),
);
server.registerTool(
  'read_page',
  {
    description: 'Reads the web page at a link. Name the link in your answer.',
    inputSchema: z.object({ url: z.url() }),
  },
  async ({ url }) => answer(await readPage(url)),
);

await server.connect(new StdioServerTransport());
