import { ChangePassword, signOut, useSend, WelcomePage } from '@netro-auth/core/pages';
import type { WhoAmI } from '@netrobot/api';
import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { call, useLoaded } from './api.js';
import { served } from './base.js';
import { Icon } from './Icon.js';
import { Logo } from './Logo.js';
import { PicturesFrom } from './SlideView.js';
import { useRoute } from './route.js';
import { words } from './words.js';

// The editor is large, and the list does without it.
const SharedPage = lazy(() => import('./Shared.js'));
const SharedList = lazy(async () => ({ default: (await import('./Shared.js')).SharedList }));

const shared = (artefactId: string, id: string) =>
  served(`/api/shared/${artefactId}/pictures/${id}`);

/** NetroBot for a user the owner added: what is shared with them, and nothing else. */
function Visitor({ name, email }: { name: string; email: string }) {
  const [screen, id] = useRoute();
  return (
    <PicturesFrom value={shared}>
      <div className="visitor">
        <header>
          <a className="brand" href="#/">
            <Logo /> {words.name}
          </a>
          <a href="#/me" title={email}>
            <Icon name="profile" /> <span className="wide-only">{name}</span>
          </a>
          <button
            type="button"
            className="plain"
            aria-label={words.signOut}
            title={words.signOut}
            onClick={() => void signOut()}
          >
            <Icon name="signOut" />
          </button>
        </header>
        <main>
          <Suspense fallback={<p className="center">{words.loading}</p>}>
            {screen === 'shared' && id ? (
              <SharedPage key={id} id={id} />
            ) : screen === 'me' ? (
              <section>
                <h1>{name}</h1>
                <p className="quiet">{email}</p>
                <ChangePassword />
              </section>
            ) : (
              <SharedList />
            )}
          </Suspense>
        </main>
      </div>
    </PicturesFrom>
  );
}

/** What someone gets once they are signed in: all of NetroBot only if it is theirs. */
export function ForWhom({ owner }: { owner: ReactNode }) {
  const { value, problem } = useLoaded<WhoAmI>('/api/who');
  const [screen, id] = useRoute();
  const isOwnLink = value?.owner === true && screen === 'shared' && id !== undefined;
  useEffect(() => {
    if (isOwnLink) location.hash = `/artefacts/${id}`;
  }, [isOwnLink, id]);
  if (!value) return <p className="center">{problem ?? words.loading}</p>;
  return value.owner ? owner : <Visitor name={value.name} email={value.email} />;
}

/** Where the link in an invitation leads: they choose a password, and are signed in. */
export function Join({ token, brand }: { token: string; brand: ReactNode }) {
  const [user, setUser] = useState<{ name: string; email: string; from: string }>();
  const [problem, setProblem] = useState<string>();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  useEffect(() => {
    call<NonNullable<typeof user>>('/api/auth/invitation', 'POST', { token }).then(
      setUser,
      (error: Error) => setProblem(error.message),
    );
  }, [token]);
  const { send, ...sending } = useSend(async () => {
    if (password !== again) throw new Error(words.notTheSame);
    await call('/api/auth/invitation', 'POST', { token, password });
    // Whoever was signed in here before is no longer.
    location.hash = '';
    location.reload();
  });
  if (!user) {
    return (
      <WelcomePage brand={brand} title={words.invitation}>
        <p>{problem ?? words.loading}</p>
        {problem && <a href="#/">{words.toSignIn}</a>}
      </WelcomePage>
    );
  }
  const field = (label: string, value: string, set: (value: string) => void) => (
    <label>
      {label}
      <input
        required
        type="password"
        autoComplete="new-password"
        minLength={8}
        maxLength={200}
        value={value}
        onChange={(event) => set(event.target.value)}
      />
    </label>
  );
  return (
    <WelcomePage brand={brand} title={words.helloThere(user.name)}>
      <p>{words.invitedBy(user.from)}</p>
      <form className="card" onSubmit={(event) => void send(event)}>
        <label>
          {words.signInWith}
          <input readOnly type="email" autoComplete="username" value={user.email} />
        </label>
        {field(words.choosePassword, password, setPassword)}
        {field(words.passwordAgain, again, setAgain)}
        <button type="submit" className="primary" disabled={sending.busy}>
          {words.continueThere}
        </button>
        {sending.problem && (
          <p className="notice" role="alert">
            {sending.problem}
          </p>
        )}
      </form>
    </WelcomePage>
  );
}
