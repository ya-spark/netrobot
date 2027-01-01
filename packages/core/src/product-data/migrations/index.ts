import type { Migration } from 'kysely/migration';
import * as sessions from './0007-sessions.js';
import * as schedules from './0009-schedules.js';
import * as senders from './0010-senders.js';
import * as changes from './0011-changes.js';
import * as libraries from './0012-libraries.js';
import * as workflows from './0019-workflows.js';
import * as happenings from './0020-happenings.js';
import * as places from './0021-places.js';
import * as seen from './0022-seen.js';
import * as libraryFolders from './0023-library-folders.js';
import * as artefacts from './0024-artefacts.js';
import * as artefactComments from './0025-artefact-comments.js';
import * as users from './0026-users.js';
import * as brands from './0027-brands.js';

/**
 * Every change to the tables that only NetroBot has, under the same rules as the runtime's own. No
 * step may need a table that belongs to the other list.
 */
export const migrations: Record<string, Required<Migration>> = {
  '0007-sessions': sessions,
  '0009-schedules': schedules,
  '0010-senders': senders,
  '0011-changes': changes,
  '0012-libraries': libraries,
  '0019-workflows': workflows,
  '0020-happenings': happenings,
  '0021-places': places,
  '0022-seen': seen,
  '0023-library-folders': libraryFolders,
  '0024-artefacts': artefacts,
  '0025-artefact-comments': artefactComments,
  '0026-users': users,
  '0027-brands': brands,
};
