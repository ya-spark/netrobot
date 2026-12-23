import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { type Json, type Manifest, type Plugin, PluginFailure } from '@netrobot/contracts';
import { plainEnvironment } from './isolated.js';

type Server = Exclude<Manifest['entry'], string>['mcp'];

export interface McpOptions {
  /** Where a command runs. */
  folder: string;
  /**
   * This copy's own sign-in, given to a command as environment variables, and to a server on the
   * web as headers. It is asked again for each request, because a sign-in can run out.
   */
  environment?: () => Promise<Record<string, string>>;
  onCrash?: () => void;
}

/** The owner agreed to one host, and a redirect could lead to another. */
const noRedirects = (url: string | URL, init?: RequestInit) =>
  fetch(url, { ...init, redirect: 'error' });

/**
 * Makes any MCP server look like a tool plugin. What the server says about its own tools, such
 * as "read only", is only a claim. So tools have no `effect` here, and each one asks a person
 * until the owner decides otherwise.
 */
export function mcpTools(
  server: Server,
  { folder, environment = async () => ({}), onCrash }: McpOptions,
): Plugin<'tools'> {
  let client: Client | undefined;
  let stopping = false;

  return {
    async start(core) {
      stopping = false;
      const started = new Client({ name: 'netrobot', version: '0.0.0' });
      client = started;
      if ('command' in server) {
        const transport = new StdioClientTransport({
          // The same Node that runs NetroBot, whether or not "node" can be found by name.
          command: server.command === 'node' ? process.execPath : server.command,
          args: server.args ?? [],
          cwd: folder,
          env: { ...plainEnvironment(), ...(await environment()) },
          stderr: 'pipe',
        });
        transport.stderr?.on('data', (data: Buffer) => core.log('info', data.toString().trimEnd()));
        await started.connect(transport);
      } else {
        await started.connect(
          new StreamableHTTPClientTransport(new URL(server.url), {
            fetch: async (url, init) => {
              const headers = new Headers(init?.headers);
              for (const [name, value] of Object.entries(await environment())) {
                headers.set(name, value);
              }
              const answer = await noRedirects(url, { ...init, headers });
              if (answer.status === 429) {
                throw new PluginFailure(
                  'unavailable',
                  'The service says its limit is reached for now. Try again later, or tomorrow.',
                  { retry: false },
                );
              }
              return answer;
            },
          }),
        );
      }
      started.onclose = () => {
        if (!stopping) onCrash?.();
      };

      let known = new Set<string>();
      const listTools = async () => {
        const { tools } = await started.listTools();
        known = new Set(tools.map(({ name }) => name));
        return tools;
      };

      return {
        async health() {
          await started.ping();
          return { ok: true };
        },
        features: async () => [],
        async list() {
          return (await listTools()).map(({ name, description, inputSchema }) => ({
            name,
            description: description ?? '',
            input: inputSchema as Json,
          }));
        },
        async call(_scope, { tool, input }) {
          if (!known.has(tool)) await listTools();
          if (!known.has(tool)) {
            throw new PluginFailure('not_found', `There is no tool called "${tool}".`);
          }
          const result = await started.callTool({
            name: tool,
            arguments: (input ?? {}) as Record<string, unknown>,
          });
          const text = result.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));
          if (result.isError) {
            throw new PluginFailure('failed', text.join('\n') || 'The tool did not work.');
          }
          if (result.structuredContent !== undefined) return result.structuredContent as Json;
          return result.content.every(({ type }) => type === 'text')
            ? text.join('\n')
            : (result.content as unknown as Json);
        },
      };
    },
    async stop() {
      stopping = true;
      await client?.close();
    },
  };
}
