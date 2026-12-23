import type { Migration } from 'kysely/migration';
import * as secrets from './0001-secrets.js';
import * as activity from './0002-activity.js';
import * as services from './0003-services.js';
import * as activations from './0004-activations.js';
import * as jobs from './0005-jobs.js';
import * as usage from './0006-usage.js';
import * as sessions from './0007-sessions.js';
import * as edits from './0008-edits.js';
import * as schedules from './0009-schedules.js';
import * as senders from './0010-senders.js';
import * as changes from './0011-changes.js';
import * as libraries from './0012-libraries.js';
import * as trails from './0013-trails.js';

/**
 * Every change to the tables, oldest first. One that has been released never changes again.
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
  '0007-sessions': sessions,
  '0008-edits': edits,
  '0009-schedules': schedules,
  '0010-senders': senders,
  '0011-changes': changes,
  '0012-libraries': libraries,
  '0013-trails': trails,
};
