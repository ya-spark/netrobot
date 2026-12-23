import { type Json, type Manifest, PluginFailure, type Scope } from '@netrobot/contracts';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import type { Database } from '../data/database.js';
import type { Secrets } from '../data/secrets.js';
import type { Scopes } from './scopes.js';

type Values = { [name: string]: Json };
interface Schema {
  properties?: { [name: string]: { title?: string; writeOnly?: boolean } };
  required?: string[];
  [key: string]: unknown;
}

const ajv = new Ajv2020({ allErrors: true, strict: false, useDefaults: true, logger: false });

/** Splits the schema a plugin gives. A field marked `"writeOnly": true` is a password or key. */
function read(manifest: Manifest) {
  const schema = (manifest.settings ?? { type: 'object' }) as Schema;
  const fields = Object.entries(schema.properties ?? {});
  const secrets = fields.filter(([, { writeOnly }]) => writeOnly === true).map(([name]) => name);
  const open = {
    ...schema,
    type: 'object',
    properties: Object.fromEntries(fields.filter(([name]) => !secrets.includes(name))),
    required: (schema.required ?? []).filter((name) => !secrets.includes(name)),
  };
  return {
    secrets,
    needed: (schema.required ?? []).filter((name) => secrets.includes(name)),
    title: (name: string) => schema.properties?.[name]?.title ?? name,
    check: ajv.compile(open) as ValidateFunction<Values>,
  };
}

/** What is wrong with the settings a manifest describes, or nothing. */
export function settingsProblem(manifest: Manifest): string | undefined {
  try {
    read(manifest);
    return undefined;
  } catch (error) {
    return `"settings" is not a JSON Schema that can be used: ${(error as Error).message}`;
  }
}

/** Each plugin's settings, checked against its own description. */
export class Settings {
  constructor(
    private readonly db: Database,
    private readonly scopes: Scopes,
    private readonly secrets: Secrets,
  ) {}

  /** With the defaults filled in, and without passwords and keys. */
  async get(scope: Scope, manifest: Manifest): Promise<Values> {
    const { workspaceId } = this.scopes.check(scope);
    const row = await this.db
      .selectFrom('settings')
      .select('value')
      .where((is) => is.and({ workspaceId, pluginId: manifest.id }))
      .executeTakeFirst();
    const values = row ? (JSON.parse(row.value) as Values) : {};
    read(manifest).check(values);
    return values;
  }

  /** For a plugin, which can read only the secrets it describes. */
  async secret(scope: Scope, manifest: Manifest, name: string): Promise<string> {
    const { workspaceId } = this.scopes.check(scope);
    const { secrets, title } = read(manifest);
    const place = { workspaceId, pluginId: manifest.id, name };
    const secret = secrets.includes(name) ? await this.secrets.get(place) : undefined;
    if (secret === undefined) {
      throw new PluginFailure('not_found', `"${title(name)}" is not set for ${manifest.name}.`);
    }
    return secret;
  }

  /** For the settings screen. It learns which secrets are set, and never what they are. */
  async form(
    scope: Scope,
    manifest: Manifest,
  ): Promise<{ values: Values; secrets: { [name: string]: boolean } }> {
    const { workspaceId } = this.scopes.check(scope);
    const saved = await this.secrets.names({ workspaceId, pluginId: manifest.id });
    return {
      values: await this.get(scope, manifest),
      secrets: Object.fromEntries(
        read(manifest).secrets.map((name) => [name, saved.includes(name)]),
      ),
    };
  }

  /** A secret that is left out stays as it is, and an empty one is deleted. */
  async save(scope: Scope, manifest: Manifest, given: Values): Promise<void> {
    const { workspaceId } = this.scopes.check(scope);
    const { secrets, needed, title, check } = read(manifest);
    const values = structuredClone(given);
    const changed = new Map<string, string>();
    for (const name of secrets) {
      const secret = values[name];
      delete values[name];
      if (secret === undefined) continue;
      if (typeof secret !== 'string') {
        throw new PluginFailure('invalid', `"${title(name)}" must be a text.`);
      }
      changed.set(name, secret);
    }
    // The check fills in defaults. Those are not saved, so that an update can change them.
    if (!check(structuredClone(values))) {
      const problems = check.errors!.map(({ instancePath, params, message }) => {
        const missing = (params as { missingProperty?: string }).missingProperty;
        if (missing !== undefined) return `"${title(missing)}" is needed.`;
        const name = instancePath.split('/')[1];
        return name ? `"${title(name)}" ${message}.` : `The settings ${message}.`;
      });
      throw new PluginFailure('invalid', [...new Set(problems)].join(' '));
    }
    const saved = await this.secrets.names({ workspaceId, pluginId: manifest.id });
    for (const name of needed) {
      if (!(changed.get(name) ?? saved.includes(name))) {
        throw new PluginFailure('invalid', `"${title(name)}" is needed.`);
      }
    }

    for (const [name, secret] of changed) {
      const place = { workspaceId, pluginId: manifest.id, name };
      if (secret === '') await this.secrets.delete(place);
      else await this.secrets.set(place, secret);
    }
    const value = JSON.stringify(values);
    await this.db
      .insertInto('settings')
      .values({ workspaceId, pluginId: manifest.id, value })
      .onConflict((conflict) =>
        conflict.columns(['workspaceId', 'pluginId']).doUpdateSet({ value }),
      )
      .execute();
  }
}
