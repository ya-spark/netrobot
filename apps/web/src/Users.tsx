import type { Letter, UserView } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { since } from './Artefacts.js';
import { LetterCard } from './Letter.js';
import type { UsersView } from './Share.js';
import { words } from './words.js';

/** The people who can sign in besides the owner, and what each of them can open. */
export function Users() {
  const { value, problem, reload } = useLoaded<UsersView>('/api/users', 15_000);
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [own, setOwn] = useState<string>();
  const [letter, setLetter] = useState<{ userId: string; letter: Letter }>();

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed((error as Error).message);
    }
    await reload();
    setBusy(false);
  };
  const invite = async (userId: string) =>
    setLetter({
      userId,
      letter: await call<Letter>(`/api/users/${userId}/invitation`, 'POST', {}),
    });
  const add = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { id } = await call<{ id: string }>('/api/users', 'POST', { name, email });
      setName('');
      setEmail('');
      await invite(id);
    });
  };
  const about = (user: UserView) =>
    user.lastSeen ? words.lastVisit(since(user.lastSeen)) : words.userStates[user.state];
  return (
    <>
      <p className="quiet">{words.usersNote}</p>
      {(failed ?? problem) && (
        <p className="notice" role="alert">
          {failed ?? problem}
        </p>
      )}
      {value?.users.map((user) => (
        <div className="card user" key={user.id}>
          <h2>{user.name}</h2>
          <p className="quiet">
            {user.email} · {about(user)}
          </p>
          {user.artefacts.length === 0 ? (
            <p className="quiet">{words.opensNothing}</p>
          ) : (
            <ul>
              {user.artefacts.map(({ id, name, access, ends }) => (
                <li key={id}>
                  <a href={`#/artefacts/${id}`}>{name}</a>
                  <span className="quiet">
                    {' '}
                    {words.sharedAccess[access]}
                    {ends && `, ${words.untilThen(new Date(ends).toLocaleDateString())}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {letter?.userId === user.id && (
            <LetterCard
              key={letter.letter.text}
              letter={letter.letter}
              canSend={value.mail}
              close={() => setLetter(undefined)}
            />
          )}
          <p>
            <button type="button" disabled={busy} onClick={() => void run(() => invite(user.id))}>
              {user.state === 'joined' ? words.newPasswordFor : words.inviteAgain}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => {
                if (confirm(words.confirmRemoveUser(user.name))) {
                  void run(() => call(`/api/users/${user.id}`, 'DELETE'));
                }
              }}
            >
              {words.removeUser}
            </button>
          </p>
        </div>
      ))}
      <form className="card" onSubmit={add}>
        <h2>{words.newUser}</h2>
        <div className="fields">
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
        </div>
        <button type="submit" className="primary" disabled={busy}>
          {words.addUser}
        </button>
        <p className="quiet">{words.nothingSentYet}</p>
      </form>
      {value && (
        <form
          className="card"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => call('/api/users/owner-name', 'PUT', { name: own ?? value.ownerName }));
          }}
        >
          <label>
            {words.ownerName}
            <input
              required
              maxLength={60}
              value={own ?? value.ownerName}
              onChange={(event) => setOwn(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || (own ?? value.ownerName) === value.ownerName}>
            {words.save}
          </button>
        </form>
      )}
    </>
  );
}
