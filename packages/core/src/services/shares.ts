import { type Id, PluginFailure, type Scope } from '@netro-runtime/contracts';
import type { ActivityLog, Scopes } from '@netro-runtime/core';
import {
  type ArtefactContent,
  type ArtefactShares,
  boxesOf,
  type CommentPlace,
  type Deck,
  type DocNode,
  type SharedAccess,
  type SharedArtefact,
  type SharedComments,
  type SharedRow,
  type Sheet,
  shownIn,
  type Slide,
  withoutNotes,
} from '@netrobot/api';
import type { Selectable } from 'kysely';
import { type ArtefactKind, artefactKinds } from '../artefacts/kinds.js';
import type { Picture } from '../artefacts/pictures.js';
import type { NetroBotDatabase } from '../product-data/database.js';
import type { NetroBotTables } from '../product-data/tables.js';
import type { Artefacts } from './artefacts.js';
import { type Comments, placed } from './comments.js';
import type { Live } from './live.js';
import { stateOf, type UserRow, type Users } from './users.js';

type Row = Selectable<NetroBotTables['artefacts']>;

/** The same whether it is not there or not theirs, so that nobody learns what there is. */
const closed = () =>
  new PluginFailure('not_found', 'This is not shared with you, or no longer. Ask who sent it.');

/** A visit within this time of the last one is the same visit. */
const oneVisit = 60 * 60_000;

/** A slide with only what its layout shows, and without what the speaker says. */
function seenSlide(slide: Slide): Slide {
  const parts = new Set<string>(boxesOf(slide).map(({ part }) => part));
  const { id, layout, title, text, more, picture, table, chart, diagram } = slide;
  return {
    ...{ id, layout, notes: '' },
    title: parts.has('title') ? title : '',
    text: parts.has('text') ? text : '',
    ...(parts.has('more') && more !== undefined && { more }),
    ...(parts.has('picture') && picture && { picture }),
    ...(parts.has('table') && table && { table }),
    ...(parts.has('chart') && chart && { chart }),
    ...(parts.has('diagram') && diagram && { diagram: withoutNotes(diagram) }),
  };
}

/** What the cells show, and not how it was calculated. */
const seenSheet = ({ tabs, brand }: Sheet): Sheet => ({
  ...(brand && { brand }),
  tabs: tabs.map(({ parts: _, charts, cells, ...tab }) => ({
    ...tab,
    ...(charts && {
      // Where the numbers come from is not said.
      charts: charts.map((chart) => ({ ...chart, labels: undefined, series: [] })),
    }),
    cells: Object.fromEntries(
      Object.entries(cells).map(([at, cell]) => {
        const out = shownIn(cell);
        return [
          at,
          {
            ...(out && { out }),
            ...(cell.is && { is: cell.is }),
            ...(cell.tone && { tone: cell.tone }),
            ...(cell.look && { look: cell.look }),
          },
        ];
      }),
    ),
  })),
});

/** Without where the numbers in it come from. */
const seenPart = (node: DocNode): DocNode => ({
  ...node,
  ...((node.type === 'numbers' || node.type === 'chart') && {
    attrs: { ...node.attrs, sheet: '', part: '', name: '' },
  }),
  ...(node.type === 'diagram' && {
    attrs: { text: withoutNotes(String(node.attrs!['text'])) },
  }),
  ...(node.content && { content: node.content.map(seenPart) }),
});

/** What users get of an artefact. Nothing that is not to be seen on it is sent to them. */
export function seenContent(kind: ArtefactKind, content: ArtefactContent): ArtefactContent {
  if (kind === 'sheet') return seenSheet(content as Sheet);
  if (kind === 'document') return seenPart(content as DocNode);
  const deck = content as Deck;
  return { ...deck, slides: deck.slides.map(seenSlide) };
}

export interface SharesOptions {
  db: NetroBotDatabase;
  scopes: Scopes;
  activity: ActivityLog;
  artefacts: Artefacts;
  comments: Comments;
  users: Users;
  live: Live;
}

/** Who may open which artefact, and what they then get. */
export class Shares {
  private readonly visits = new Map<string, number>();

  constructor(private readonly options: SharesOptions) {}

  // For the owner.

  async of(scope: Scope, artefactId: Id): Promise<Omit<ArtefactShares, 'link'>> {
    await this.options.artefacts.row(scope, artefactId);
    const rows = await this.options.db
      .selectFrom('artefactShares')
      .innerJoin('users', 'users.id', 'artefactShares.userId')
      .select(['userId', 'name', 'email', 'access', 'ends', 'paused'])
      .select(['password', 'invitationEnds'])
      .where('artefactId', '=', artefactId)
      .orderBy('name')
      .execute();
    return {
      paused: rows.some(({ paused }) => paused === 1),
      with: rows.map(({ ends, userId, name, email, access, password, invitationEnds }) => ({
        ...{ userId, name, email, access },
        state: stateOf({ password, invitationEnds }),
        ...(ends !== null && { ends }),
      })),
    };
  }

  async set(
    scope: Scope,
    artefactId: Id,
    userId: Id,
    given: { access: SharedAccess; ends?: string | null },
  ): Promise<void> {
    const { workspaceId, name } = await this.options.artefacts.row(scope, artefactId);
    const user = await this.options.users.find(userId);
    if (!user) throw new PluginFailure('not_found', 'That user does not exist.');
    const ends = given.ends ? new Date(given.ends) : undefined;
    if (ends && !(ends.getTime() > Date.now())) {
      throw new PluginFailure('invalid', 'Choose a day that is still to come.');
    }
    const before = await this.of(scope, artefactId);
    if (before.with.length === 0) await this.options.comments.keepPrivate(artefactId);
    const values = { access: given.access, ends: ends?.toISOString() ?? null };
    await this.options.db
      .insertInto('artefactShares')
      .values({
        ...{ workspaceId, artefactId, userId, ...values },
        ...{ paused: before.paused ? 1 : 0, at: new Date().toISOString() },
      })
      .onConflict((conflict) => conflict.columns(['artefactId', 'userId']).doUpdateSet(values))
      .execute();
    this.options.live.tell(artefactId, 'shares');
    if (!before.with.some((one) => one.userId === userId)) {
      await this.record(scope, 'owner', 'artefact.shared', `Shared "${name}" with ${user.name}`);
    }
  }

  async remove(scope: Scope, artefactId: Id, userId: Id): Promise<void> {
    const { name } = await this.options.artefacts.row(scope, artefactId);
    const user = await this.options.users.find(userId);
    await this.options.db
      .deleteFrom('artefactShares')
      .where((is) => is.and({ artefactId, userId }))
      .execute();
    this.options.live.tell(artefactId, 'shares');
    const who = user?.name ?? 'someone';
    await this.record(scope, 'owner', 'artefact.unshared', `Stopped sharing "${name}" with ${who}`);
  }

  /** Lets nobody in for a while, and forgets nobody. */
  async pause(scope: Scope, artefactId: Id, paused: boolean): Promise<void> {
    const { name } = await this.options.artefacts.row(scope, artefactId);
    await this.options.db
      .updateTable('artefactShares')
      .set({ paused: paused ? 1 : 0 })
      .where('artefactId', '=', artefactId)
      .execute();
    this.options.live.tell(artefactId, 'shares');
    const what = paused ? `Paused the sharing of "${name}"` : `Shared "${name}" again`;
    await this.record(scope, 'owner', 'artefact.paused', what);
  }

  // For the users. Each of these looks up first whether they may.

  async list(userId: Id): Promise<SharedRow[]> {
    const by = await this.options.users.ownerName();
    const rows = await this.options.db
      .selectFrom('artefactShares')
      .innerJoin('artefacts', 'artefacts.id', 'artefactShares.artefactId')
      .select(['artefacts.id', 'kind', 'name', 'artefacts.at', 'access', 'ends'])
      .where((is) => is.and({ userId, paused: 0 }))
      .orderBy('artefacts.at', 'desc')
      .execute();
    return rows.filter(isOpen).map(({ id, kind, name, at, access }) => ({
      ...{ id, kind, name, access, by, changedAt: at },
    }));
  }

  /** What they may do with it, and nothing if they may not see it. */
  async may(userId: Id, artefactId: Id): Promise<SharedAccess | undefined> {
    const row = await this.options.db
      .selectFrom('artefactShares')
      .innerJoin('users', 'users.id', 'artefactShares.userId')
      .select(['access', 'ends'])
      .where((is) => is.and({ userId, artefactId, paused: 0 }))
      .executeTakeFirst();
    return row && isOpen(row) ? row.access : undefined;
  }

  async get(userId: Id, artefactId: Id): Promise<SharedArtefact> {
    const { row, access, user } = await this.open(userId, artefactId);
    await this.visited(user, row);
    return {
      ...{ id: row.id, kind: row.kind, name: row.name, changedAt: row.at, access },
      by: await this.options.users.ownerName(),
      content: seenContent(row.kind, JSON.parse(row.content) as ArtefactContent),
    };
  }

  /** Only one that is to be seen on it now. */
  async picture(userId: Id, artefactId: Id, pictureId: Id): Promise<Picture> {
    const { row } = await this.open(userId, artefactId);
    const content = seenContent(row.kind, JSON.parse(row.content) as ArtefactContent);
    if (!artefactKinds[row.kind].pictures(content).includes(pictureId)) throw closed();
    const found = await this.options.db
      .selectFrom('artefactFiles')
      .select(['type', 'bytes'])
      .where((is) => is.and({ artefactId, id: pictureId }))
      .executeTakeFirst();
    if (!found?.type.startsWith('image/')) throw closed();
    return found;
  }

  async comments(userId: Id, artefactId: Id): Promise<SharedComments> {
    const { row } = await this.open(userId, artefactId);
    const owner = await this.options.users.ownerName();
    const threads = await this.options.comments.forEveryone(artefactId);
    const content = seenContent(row.kind, JSON.parse(row.content) as ArtefactContent);
    const letters = (text: string) => text.replace(/\s+/g, '');
    const all = letters(artefactKinds[row.kind].words(content));
    return {
      threads: threads.map(({ place, comments, ...thread }) => ({
        ...thread,
        // Words that the owner has taken out are not told here either.
        place:
          place.quote && !all.includes(letters(place.quote)) ? { quote: '' } : placed(place, row),
        comments: comments.map(({ id, at, text, userId: by, agentId, byName }) => ({
          ...{ id, at, text },
          by: by === 'owner' ? owner : byName,
          from: agentId !== null ? 'agent' : by === userId ? 'you' : 'person',
        })),
      })),
    };
  }

  async comment(
    userId: Id,
    artefactId: Id,
    given: { text: string; place?: CommentPlace; threadId?: Id },
  ): Promise<{ threadId: Id }> {
    const { row, access, user } = await this.open(userId, artefactId);
    if (access !== 'comment') throw new PluginFailure('not_allowed', 'You can only look at this.');
    const made = await this.options.comments.addFor(row, user, given);
    await this.record(
      this.options.scopes.make({ workspaceId: row.workspaceId, userId }),
      userId,
      'artefact.commented',
      `${user.name} commented on "${row.name}"`,
    );
    return made;
  }

  private async open(
    userId: Id,
    artefactId: Id,
  ): Promise<{ row: Row; access: SharedAccess; user: UserRow }> {
    const access = await this.may(userId, artefactId);
    const user = await this.options.users.find(userId);
    const row = await this.options.db
      .selectFrom('artefacts')
      .selectAll()
      .where('id', '=', artefactId)
      .executeTakeFirst();
    if (!access || !user || !row) throw closed();
    return { row, access, user };
  }

  private async visited(user: UserRow, { workspaceId, id, name }: Row): Promise<void> {
    await this.options.users.seen(user.id);
    const key = `${user.id}/${id}`;
    const now = Date.now();
    const last = this.visits.get(key) ?? 0;
    this.visits.set(key, now);
    if (now - last < oneVisit) return;
    await this.record(
      this.options.scopes.make({ workspaceId, userId: user.id }),
      user.id,
      'artefact.opened',
      `${user.name} opened "${name}"`,
    );
  }

  private async record(scope: Scope, by: Id, action: string, summary: string): Promise<void> {
    await this.options.activity.add(scope, {
      by: { type: 'user', id: by },
      ...{ action, summary, result: 'done', decidedBy: { userId: by } },
    });
  }
}

const isOpen = ({ ends }: { ends: string | null }) =>
  ends === null || ends > new Date().toISOString();
