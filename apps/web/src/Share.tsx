import type { ArtefactShares, Letter, SharedAccess, UserView } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Copy } from './Copy.js';
import { Icon } from './Icon.js';
import { LetterCard } from './Letter.js';
import { words } from './words.js';

export type UsersView = { users: UserView[]; ownerName: string; mail: boolean };

/** The last moment of a day, where the person is. */
export const endOf = (day: string) => new Date(`${day}T23:59:59`).toISOString();
const dayOf = (at: string) => {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** Who can open an artefact, and who has it open now. */
export function Share(props: {
  artefactId: string;
  shares: ArtefactShares | undefined;
  reload(): Promise<void>;
  /** The names of those who have it open. */
  here: string[];
}) {
  const { artefactId, shares, reload, here } = props;
  const path = `/api/artefacts/${artefactId}/shares`;
  const all = useLoaded<UsersView>('/api/users');
  const [who, setWho] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [own, setOwn] = useState<string>();
  const [access, setAccess] = useState<SharedAccess>('comment');
  const [letter, setLetter] = useState<Letter>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem((error as Error).message);
    }
    await Promise.all([reload(), all.reload()]);
    setBusy(false);
  };
  const write = async (userId: string, isNew: boolean) =>
    setLetter(
      isNew
        ? await call<Letter>(`/api/users/${userId}/invitation`, 'POST', { artefactId })
        : await call<Letter>(`/api/artefacts/${artefactId}/letter?userId=${userId}`),
    );
  const add = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (own?.trim()) await call('/api/users/owner-name', 'PUT', { name: own });
      const { id } =
        who === 'new'
          ? await call<{ id: string }>('/api/users', 'POST', { name, email })
          : { id: who };
      await call(`${path}/${id}`, 'PUT', { access });
      const isNew = all.value?.users.find((one) => one.id === id)?.state !== 'joined';
      setWho('');
      setName('');
      setEmail('');
      await write(id, isNew);
    });
  };

  if (!shares || !all.value) return <p className="quiet">{all.problem ?? words.loading}</p>;
  const { users, ownerName, mail } = all.value;
  const others = users.filter(({ id }) => !shares.with.some(({ userId }) => userId === id));
  const isNew = who === 'new' || others.length === 0;
  return (
    <div className="share">
      <p className="quiet">{words.shareItNote}</p>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {shares.with.length > 0 && (
        <>
          <p className="share-link">
            <code>{shares.link}</code>
            <Copy text={() => shares.link} label={words.copyLink} />
          </p>
          <label className="check">
            <input
              type="checkbox"
              role="switch"
              checked={!shares.paused}
              disabled={busy}
              onChange={(event) =>
                void run(() => call(path, 'PUT', { paused: !event.target.checked }))
              }
            />
            <span>
              {shares.paused ? words.sharingPaused : words.sharingOn}
              <span className="about">{words.sharingSwitch}</span>
            </span>
          </label>
          <ul className="shared-with">
            {shares.with.map((one) => {
              const set = (next: { access?: SharedAccess; day?: string }) => {
                const day = next.day ?? (one.ends ? dayOf(one.ends) : '');
                void run(() =>
                  call(`${path}/${one.userId}`, 'PUT', {
                    access: next.access ?? one.access,
                    ...(day && { ends: endOf(day) }),
                  }),
                );
              };
              return (
                <li key={one.userId}>
                  <p>
                    <b>{one.name}</b>{' '}
                    {here.includes(one.name) && <span className="badge">{words.hasItOpen}</span>}
                    {one.state !== 'joined' && (
                      <span className="badge">{words.userStates[one.state]}</span>
                    )}
                    <span className="about">{one.email}</span>
                  </p>
                  <span className="share-row">
                    <select
                      aria-label={words.whatTheyCan(one.name)}
                      value={one.access}
                      disabled={busy}
                      onChange={(event) => set({ access: event.target.value as SharedAccess })}
                    >
                      <option value="view">{words.sharedAccess.view}</option>
                      <option value="comment">{words.sharedAccess.comment}</option>
                    </select>
                    <label className="until">
                      {words.untilWhen}
                      <input
                        type="date"
                        value={one.ends ? dayOf(one.ends) : ''}
                        disabled={busy}
                        onChange={(event) => set({ day: event.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="plain"
                      aria-label={words.writeTo(one.name)}
                      title={words.writeTo(one.name)}
                      disabled={busy}
                      onClick={() => void run(() => write(one.userId, one.state !== 'joined'))}
                    >
                      <Icon name="mail" />
                    </button>
                    <button
                      type="button"
                      className="plain"
                      aria-label={words.stopSharing(one.name)}
                      title={words.stopSharing(one.name)}
                      disabled={busy}
                      onClick={() => void run(() => call(`${path}/${one.userId}`, 'DELETE'))}
                    >
                      <Icon name="close" />
                    </button>
                  </span>
                  {one.ends && one.ends < new Date().toISOString() && (
                    <p className="about">{words.sharingEnded}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {letter ? (
        <LetterCard
          key={letter.text}
          letter={letter}
          canSend={mail}
          close={() => setLetter(undefined)}
        />
      ) : (
        <form onSubmit={add}>
          <h3>{words.shareWith}</h3>
          {others.length > 0 && (
            <select
              required
              aria-label={words.shareWith}
              value={who}
              onChange={(event) => setWho(event.target.value)}
            >
              <option value="">{words.chooseUser}</option>
              {others.map(({ id, name, email }) => (
                <option key={id} value={id}>
                  {name} ({email})
                </option>
              ))}
              <option value="new">{words.newUser}</option>
            </select>
          )}
          {isNew && (
            <>
              <label>
                {words.theirName}
                <input
                  required
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label>
                {words.theirEmail}
                <input
                  required
                  type="email"
                  maxLength={200}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
            </>
          )}
          {ownerName === '' && (
            <label>
              {words.ownerName}
              <input
                required
                maxLength={60}
                value={own ?? ''}
                onChange={(event) => setOwn(event.target.value)}
              />
            </label>
          )}
          <select
            aria-label={words.whatTheyCan('')}
            value={access}
            onChange={(event) => setAccess(event.target.value as SharedAccess)}
          >
            <option value="view">{words.sharedAccess.view}</option>
            <option value="comment">{words.sharedAccess.comment}</option>
          </select>
          <button
            type="submit"
            className="primary"
            disabled={busy || (!isNew && who === '')}
            onClick={() => others.length === 0 && setWho('new')}
          >
            {words.shareIt}
          </button>
          <p className="about">{words.nothingSentYet}</p>
        </form>
      )}
    </div>
  );
}
