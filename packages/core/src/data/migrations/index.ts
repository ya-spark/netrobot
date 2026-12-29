import type { Migration } from 'kysely/migration';
import * as secrets from './0001-secrets.js';
import * as activity from './0002-activity.js';
import * as services from './0003-services.js';
import * as activations from './0004-activations.js';
import * as jobs from './0005-jobs.js';
import * as usage from './0006-usage.js';
import * as edits from './0008-edits.js';
import * as trails from './0013-trails.js';
import * as framework from './0014-framework.js';

/**
 * Every change to the runtime's own tables, oldest first. A product has a list of its own. One that has been released never changes again.
 *
 * Going back must lose nothing, because the user can go forward again. So `down` never drops a
 * table or a column that holds data. An older version ignores what it does not know, and `up`
 * uses `ifNotExists`. The tests check this for every migration.
 */
export const migrations: Record<string, Required<Migration>> = {
  '0001-secrets': secrets,
  '0002-activity': activity,
  '0003-services': services,
  '0004-activations': activations,
  '0005-jobs': jobs,
  '0006-usage': usage,
  '0008-edits': edits,
  '0013-trails': trails,
  '0014-framework': framework,
};
