import semver from 'semver';
import { z } from 'zod';
import type { Json } from './basics.js';

export const pluginTypes = [
  'accounts',
  'agents',
  'framework',
  'models',
  'memory',
  'gateways',
  'tools',
  'channels',
  'automation',
  'safety',
] as const;
export type PluginType = (typeof pluginTypes)[number];

/** Exactly one plugin of these types is active at a time. The others can have many. */
export const singleTypes: readonly PluginType[] = [
  'accounts',
  'agents',
  'framework',
  'memory',
  'gateways',
  'safety',
];

/** The current major version of each type's interface. */
export const interfaceVersion = 1;

/**
 * The version of the runtime, which a plugin must work with. It goes up with every change that a
 * plugin or a product can notice.
 */
export const runtimeVersion = '0.1.0';

export const manifestFile = 'netro.plugin.json';

export const eventNames = [
  'message.received',
  'job.started',
  'job.step',
  'job.finished',
  'approval.requested',
  'approval.answered',
  'change.answered',
  'memory.saved',
  'agent.changed',
  'permission.changed',
  'automation.changed',
  'skill.changed',
  'everything.paused',
  'plugin.changed',
] as const;
export type EventName = (typeof eventNames)[number];

const text = z.string().trim().min(1, 'cannot be empty');
const insidePackage = z
  .string()
  .regex(/^(\.\/)?[^/\\:]/, 'must be a path inside the package, such as "./index.js"')
  .refine((path) => !path.split(/[/\\]/).includes('..'), 'cannot leave the package folder');

const permissions = z.strictObject({
  use: z.array(z.enum(pluginTypes)).optional(),
  events: z.array(z.enum(eventNames)).optional(),
  network: z
    .array(
      z
        .string()
        .regex(
          /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/i,
          'must be a host name without https://, such as "api.example.com"',
        ),
    )
    .optional(),
  files: z.array(z.strictObject({ path: text, write: z.boolean() })).optional(),
  commands: z.array(text).optional(),
  manage: z.boolean().optional(),
});

const oauth = z.strictObject({
  authorizeUrl: z.url({ protocol: /^https?$/ }),
  tokenUrl: z.url({ protocol: /^https?$/ }),
  revokeUrl: z.url({ protocol: /^https?$/ }).optional(),
  scopes: z.array(text).min(1),
  params: z.record(z.string(), z.string()).optional(),
  /** Where the owner makes their key. */
  setupUrl: z.url({ protocol: /^https$/ }).optional(),
});

const signIn = z.union([
  z.strictObject({ oauth }),
  z.strictObject({
    /** A key the person pastes, given to the server under this name. */
    key: z.strictObject({ name: text, setupUrl: z.url({ protocol: /^https$/ }).optional() }),
  }),
]);

const names = z.array(text);
const toolFacts = z.strictObject({
  effect: z.enum(['read', 'draft', 'change', 'send', 'post', 'spend', 'delete', 'erase', 'run']),
  /** Gives back what others wrote, which is read with no tools before the agent sees it. */
  untrusted: z.boolean().optional(),
  /** Which arguments say who something goes to, so that a rule can be kept to them. */
  recipients: z
    .strictObject({
      from: names,
      /** Without these, others are chosen by the tool. */
      needs: names.optional(),
      /** With any of these, others are chosen by the tool. */
      unless: names.optional(),
      /** What says which message it is, when the tool chooses. */
      other: names.optional(),
    })
    .optional(),
});

/** How a person signs in to the service behind a tool server. */
export type SignInSpec = z.infer<typeof signIn>;
/** What a package that comes with the product says one of its tools does. */
export type ToolFacts = z.infer<typeof toolFacts>;

/** All refused unless listed here and accepted by the owner. */
export interface Permissions {
  /** Other plugin types it may call. */
  use?: PluginType[] | undefined;
  /** Events it may receive. */
  events?: EventName[] | undefined;
  /** Hosts it may reach, such as "api.example.com". */
  network?: string[] | undefined;
  /** Folders outside its own that it may read or change. */
  files?: { path: string; write: boolean }[] | undefined;
  /** Programs it may run. */
  commands?: string[] | undefined;
  /** May ask the core to change the product itself, through `Core.manage`. */
  manage?: boolean | undefined;
}

/** What `netro.plugin.json` holds. The core reads it without running any plugin code. */
export interface Manifest {
  /** Such as "memory-simple". Never changes. */
  id: string;
  type: PluginType;
  name: string;
  description: string;
  author: { name: string; url?: string | undefined };
  version: string;
  /** Versions of the runtime it works with, such as ">=1.2 <3". */
  runtime: string;
  /** Major version of its type's interface. */
  interface: number;
  /** The file to start. A tool plugin gives an MCP server instead. */
  entry: string | { mcp: { command: string; args?: string[] | undefined } | { url: string } };
  permissions: Permissions;
  /** JSON Schema. The core draws the settings form from it. */
  settings?: { [key: string]: Json } | undefined;
  /** For a tool server that needs an account. */
  signIn?: SignInSpec | undefined;
  /** What its tools do. Believed only for a package that comes with the product. */
  tools?: Record<string, ToolFacts> | undefined;
  /** Goes up by one each time the plugin stores its data differently. */
  dataVersion: number;
}

const manifest = z
  .strictObject({
    id: z
      .string()
      .regex(
        /^[a-z0-9]+(-[a-z0-9]+)*$/,
        'can use only small letters, numbers and single dashes, such as "memory-simple"',
      ),
    type: z.enum(pluginTypes),
    name: text,
    description: text,
    author: z.strictObject({ name: text, url: z.url({ protocol: /^https?$/ }).optional() }),
    version: z.string().refine((v) => semver.valid(v) === v, 'must be a version such as "1.0.0"'),
    runtime: z
      .string()
      .refine(
        (v) => v.trim() !== '' && semver.validRange(v) !== null,
        'must say which versions of the runtime it works with, such as ">=1.2 <3"',
      ),
    interface: z.int().min(1),
    entry: z.union(
      [
        insidePackage,
        z.strictObject({
          mcp: z.union([
            z.strictObject({ command: text, args: z.array(z.string()).optional() }),
            z.strictObject({ url: z.url({ protocol: /^https?$/ }) }),
          ]),
        }),
      ],
      'must be a file inside the package, or { "mcp": ... } with a command or a url',
    ),
    permissions,
    settings: z.record(z.string(), z.json()).optional(),
    signIn: signIn.optional(),
    tools: z.record(z.string(), toolFacts).optional(),
    dataVersion: z.int().min(1),
  })
  .superRefine(({ type, entry, permissions }, ctx) => {
    const isServer = typeof entry !== 'string';
    // Tools that change the product need the core, which a server cannot reach, so they are code.
    const own = type === 'tools' && !isServer && permissions.manage === true;
    if ((type === 'tools') !== isServer && !own) {
      ctx.addIssue({
        code: 'custom',
        path: ['entry'],
        message: isServer
          ? 'can be an MCP server only for a plugin of type "tools"'
          : 'must be an MCP server, because the type is "tools"',
      });
    }
  });

/** Checks a manifest, and says in plain words everything that is wrong with it. */
export function checkManifest(
  value: unknown,
): { ok: true; manifest: Manifest } | { ok: false; problems: string[] } {
  const result = manifest.safeParse(value);
  if (result.success) return { ok: true, manifest: result.data };
  return {
    ok: false,
    problems: result.error.issues.map((issue) => {
      const where = issue.path.map(String).join('.');
      if (issue.code === 'unrecognized_keys') {
        const keys = issue.keys.map((key) => `"${key}"`).join(', ');
        return `${where ? `"${where}"` : 'The manifest'} has something unknown: ${keys}`;
      }
      return where ? `"${where}": ${issue.message}` : issue.message;
    }),
  };
}
