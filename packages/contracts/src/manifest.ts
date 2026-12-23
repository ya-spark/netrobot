import semver from 'semver';
import { z } from 'zod';
import type { Json } from './basics.js';

export const pluginTypes = [
  'accounts',
  'agents',
  'runtime',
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
  'runtime',
  'memory',
  'gateways',
  'safety',
];

/** The current major version of each type's interface. */
export const interfaceVersion = 1;

export const manifestFile = 'netrobot.plugin.json';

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
  /** May ask the core to change NetroBot itself, through `Core.manage`. */
  manage?: boolean | undefined;
}

/** What `netrobot.plugin.json` holds. The core reads it without running any plugin code. */
export interface Manifest {
  /** Such as "memory-simple". Never changes. */
  id: string;
  type: PluginType;
  name: string;
  description: string;
  author: { name: string; url?: string | undefined };
  version: string;
  /** NetroBot versions it works with, such as ">=1.2 <3". */
  netrobot: string;
  /** Major version of its type's interface. */
  interface: number;
  /** The file to start. A tool plugin gives an MCP server instead. */
  entry: string | { mcp: { command: string; args?: string[] | undefined } | { url: string } };
  permissions: Permissions;
  /** JSON Schema. The core draws the settings form from it. */
  settings?: { [key: string]: Json } | undefined;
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
    netrobot: z
      .string()
      .refine(
        (v) => v.trim() !== '' && semver.validRange(v) !== null,
        'must say which NetroBot versions it works with, such as ">=1.2 <3"',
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
    dataVersion: z.int().min(1),
  })
  .superRefine(({ type, entry }, ctx) => {
    const isServer = typeof entry !== 'string';
    if ((type === 'tools') !== isServer) {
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
