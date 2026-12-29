import {
  type Costs as Summary,
  type Id,
  type ModelInfo,
  type ModelPart,
  type Models,
  PluginFailure,
  type Price,
  type Scope,
} from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { Tables } from '../data/tables.js';
import type { Scopes } from './scopes.js';

const capName = 'costs.cap';
const jobCapName = 'costs.jobCap';
/** What one job may spend before it stops to ask, unless the user chose otherwise. */
const defaultJobCap = 1;
const pricesName = 'costs.prices';
/** How long a model's price is remembered before its plugin is asked again. */
const remember = 10 * 60_000;

/** Prices the user entered, by plugin and model. */
type Prices = { [key: string]: Price };

const keyOf = (pluginId: string, model: string) => `${pluginId}/${model}`;
const dollars = (amount: number) => `$${amount.toFixed(2)}`;
const costOf = (price: Price, inputTokens: number, outputTokens: number) =>
  (inputTokens * price.input + outputTokens * price.output) / 1_000_000;

function limit(cap: number | null): number | null {
  if (cap !== null && !(Number.isFinite(cap) && cap >= 0)) {
    throw new PluginFailure('invalid', 'The limit must be an amount of 0 or more.');
  }
  return cap;
}

/** The start of this month where the computer is. */
function monthStart(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
}

/**
 * Counts what AI requests cost, and stops them at the month's limit. The core does this, so that
 * it works the same whatever framework or models plugin is used.
 */
export class Costs {
  private readonly listed = new Map<string, { at: number; models: Promise<ModelInfo[]> }>();

  /** What a job had spent when the person last told it to go on. After a restart it asks again. */
  private readonly agreed = new Map<Id, number>();

  constructor(
    private readonly db: Database,
    private readonly scopes: Scopes,
  ) {}

  /** The same plugin, but every request is checked against the limit and counted. */
  meter(pluginId: string, models: Models): Models {
    const run = (scope: Scope, request: Parameters<Models['run']>[1]) =>
      this.run(pluginId, models, scope, request);
    return {
      features: () => models.features(),
      health: () => models.health(),
      list: (scope) => models.list(scope),
      run,
    };
  }

  private async *run(
    pluginId: string,
    models: Models,
    scope: Scope,
    request: Parameters<Models['run']>[1],
  ): AsyncIterable<ModelPart> {
    const { workspaceId, agentId, jobId } = this.scopes.check(scope);
    const price = await this.price(pluginId, models, scope, request.model);
    const free = price?.input === 0 && price.output === 0;
    if (!free) {
      await this.refuseAtCap(workspaceId);
      if (jobId !== undefined) await this.refuseAtJobCap(workspaceId, jobId);
    }
    for await (const part of models.run(scope, request)) {
      // Counted before it is passed on, so the next request sees it.
      if (part.type === 'end') {
        const { inputTokens, outputTokens } = part;
        await this.db
          .insertInto('usage')
          .values({
            workspaceId,
            agentId: agentId ?? null,
            jobId: jobId ?? null,
            pluginId,
            model: request.model,
            inputTokens,
            outputTokens,
            cost: price ? costOf(price, inputTokens, outputTokens) : null,
            at: new Date().toISOString(),
          })
          .execute();
      }
      yield part;
    }
  }

  private async price(
    pluginId: string,
    models: Models,
    scope: Scope,
    model: string,
  ): Promise<Price | undefined> {
    const { workspaceId } = this.scopes.check(scope);
    const own = (await this.prices(workspaceId))[keyOf(pluginId, model)];
    if (own) return own;
    const place = keyOf(workspaceId, pluginId);
    let known = this.listed.get(place);
    if (!known || Date.now() - known.at > remember) {
      // Without a list, the price is not known. The request itself will say what is wrong.
      known = { at: Date.now(), models: models.list(scope).catch(() => []) };
      this.listed.set(place, known);
    }
    const info = (await known.models).find(({ id }) => id === model);
    if (!info) this.listed.delete(place);
    return info?.price ?? (info?.local ? { input: 0, output: 0 } : undefined);
  }

  private async refuseAtCap(workspaceId: Id): Promise<void> {
    const cap = await this.cap(workspaceId);
    if (cap === null) return;
    const spent = (await this.month(workspaceId)).reduce((sum, row) => sum + (row.cost ?? 0), 0);
    if (spent < cap) return;
    throw new PluginFailure(
      'not_allowed',
      `You have reached your limit of ${dollars(cap)} for AI costs this month. ` +
        'Raise it in Settings, then press Try again.',
    );
  }

  private async refuseAtJobCap(workspaceId: Id, jobId: Id): Promise<void> {
    const cap = await this.jobCap(workspaceId);
    if (cap === null) return;
    const spent = await this.spentOn(workspaceId, jobId);
    if (spent - (this.agreed.get(jobId) ?? 0) < cap) return;
    throw new PluginFailure(
      'not_allowed',
      `This task has used about ${dollars(spent)} of AI, so it stopped to check with you. ` +
        'Press Try again to let it go on, or change the limit for one task in Settings.',
    );
  }

  private async spentOn(workspaceId: Id, jobId: Id): Promise<number> {
    const rows = await this.db
      .selectFrom('usage')
      .selectAll()
      .where((is) => is.and({ workspaceId, jobId }))
      .execute();
    const priced = await this.withPrices(workspaceId, rows);
    return priced.reduce((sum, { cost }) => sum + (cost ?? 0), 0);
  }

  /** A person told the job to go on, so it may spend as much again. */
  async goOn(workspaceId: Id, jobId: Id): Promise<void> {
    this.agreed.set(jobId, await this.spentOn(workspaceId, jobId));
  }

  /** This month's requests. One with no price gets the price the user has entered since. */
  private async month(workspaceId: Id) {
    const rows = await this.db
      .selectFrom('usage')
      .selectAll()
      .where('workspaceId', '=', workspaceId)
      .where('at', '>=', monthStart())
      .execute();
    return this.withPrices(workspaceId, rows);
  }

  private async withPrices(workspaceId: Id, rows: Tables['usage'][]) {
    const prices = await this.prices(workspaceId);
    return rows.map((row) => {
      const price = row.cost === null ? prices[keyOf(row.pluginId, row.model)] : undefined;
      return price ? { ...row, cost: costOf(price, row.inputTokens, row.outputTokens) } : row;
    });
  }

  /** What has been spent this month, as an estimate, and the limit. */
  async summary(scope: Scope): Promise<Summary> {
    const { workspaceId } = this.scopes.check(scope);
    const rows = await this.month(workspaceId);
    let total = 0;
    const agents = new Map<Id, number>();
    const uncounted = new Map<string, { pluginId: string; model: string }>();
    for (const { agentId, pluginId, model, cost } of rows) {
      if (cost === null) uncounted.set(keyOf(pluginId, model), { pluginId, model });
      total += cost ?? 0;
      agents.set(agentId ?? '', (agents.get(agentId ?? '') ?? 0) + (cost ?? 0));
    }
    return {
      since: monthStart(),
      total,
      agents: [...agents].map(([agentId, cost]) => ({ agentId, cost })),
      uncounted: [...uncounted.values()],
      cap: await this.cap(workspaceId),
      jobCap: await this.jobCap(workspaceId),
      prices: await this.prices(workspaceId),
    };
  }

  /** Only for a person. A limit of null is no limit. */
  async setCap(scope: Scope, cap: number | null): Promise<void> {
    const workspaceId = this.person(scope);
    await setOption(this.db, workspaceId, capName, limit(cap));
  }

  /** Only for a person. What one job may spend before it asks. Null is no limit. */
  async setJobCap(scope: Scope, cap: number | null): Promise<void> {
    const workspaceId = this.person(scope);
    await setOption(this.db, workspaceId, jobCapName, limit(cap) ?? 'none');
  }

  /** Only for a person. Null forgets the price they entered. */
  async setPrice(scope: Scope, pluginId: string, model: string, price: Price | null) {
    const workspaceId = this.person(scope);
    const prices = await this.prices(workspaceId);
    if (price === null) delete prices[keyOf(pluginId, model)];
    else {
      const { input, output } = price;
      if (![input, output].every((amount) => Number.isFinite(amount) && amount >= 0)) {
        throw new PluginFailure('invalid', 'A price must be an amount of 0 or more.');
      }
      prices[keyOf(pluginId, model)] = { input, output };
    }
    await setOption(this.db, workspaceId, pricesName, prices as never);
  }

  private person(scope: Scope): Id {
    const { workspaceId, userId } = this.scopes.check(scope);
    if (userId === undefined) {
      throw new PluginFailure('not_allowed', 'A person must change what may be spent.');
    }
    return workspaceId;
  }

  private async cap(workspaceId: Id): Promise<number | null> {
    return (await getOption<number>(this.db, workspaceId, capName)) ?? null;
  }

  private async jobCap(workspaceId: Id): Promise<number | null> {
    const cap = await getOption<number | 'none'>(this.db, workspaceId, jobCapName);
    return cap === 'none' ? null : (cap ?? defaultJobCap);
  }

  private async prices(workspaceId: Id): Promise<Prices> {
    return ((await getOption(this.db, workspaceId, pricesName)) ?? {}) as unknown as Prices;
  }
}
