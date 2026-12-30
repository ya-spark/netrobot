import type { PluginForm } from '@netro-runtime/contracts';
import type { SignInState } from '@netrobot/api';
import { type FormEvent, type ReactNode, useState } from 'react';
import { call, useLoaded } from './api.js';
import { App } from './App.js';
import { Guide } from './Guide.js';
import { Logo } from './Logo.js';
import { words } from './words.js';

/** A form that shows what went wrong, and takes one send at a time. */
function useSend(work: () => Promise<unknown>) {
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(undefined);
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setProblem((error as Error).message);
    }
    setBusy(false);
  };
  return { send, busy, problem };
}

const Page = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="welcome">
    <p className="brand">
      <Logo /> {words.name}
    </p>
    <h1>{title}</h1>
    {children}
  </main>
);

const Problem = ({ text }: { text: string | undefined }) =>
  text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null;

function PasswordField(props: { label: string; value: string; set(value: string): void }) {
  return (
    <label>
      {props.label}
      <input
        type="password"
        required
        autoFocus
        value={props.value}
        onChange={(event) => props.set(event.target.value)}
      />
    </label>
  );
}

function SignIn({ hint, done }: { hint: string | undefined; done(): Promise<void> }) {
  const [password, setPassword] = useState('');
  const { send, busy, problem } = useSend(async () => {
    await call('/api/auth/sign-in', 'POST', { password });
    await done();
  });
  return (
    <Page title={words.signIn}>
      {hint && <p>{hint}</p>}
      <form className="card" onSubmit={(event) => void send(event)}>
        <PasswordField label={words.password} value={password} set={setPassword} />
        <button type="submit" disabled={busy}>
          {words.signIn}
        </button>
        <Problem text={problem} />
      </form>
      <p className="quiet">{words.forgot}</p>
    </Page>
  );
}

function NewPassword({ done }: { done(recoveryCode?: string): Promise<void> }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { send, busy, problem } = useSend(async () => {
    if (password !== again) throw new Error(words.notTheSame);
    const reply = await call<{ recoveryCode?: string }>('/api/auth/password', 'POST', {
      password,
    });
    await done(reply.recoveryCode);
  });
  return (
    <Page title={words.choosePassword}>
      <p>{words.passwordRule}</p>
      <form className="card" onSubmit={(event) => void send(event)}>
        <PasswordField label={words.newPassword} value={password} set={setPassword} />
        <label>
          {words.again}
          <input
            type="password"
            required
            value={again}
            onChange={(event) => setAgain(event.target.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          {words.save}
        </button>
        <Problem text={problem} />
      </form>
    </Page>
  );
}

interface Schema {
  help?: string;
  properties?: Record<
    string,
    { type?: string; writeOnly?: boolean; title?: string; help?: string }
  >;
}

/** One way to get an AI model: a key from a provider, or a model on this computer. */
function Choice({ plugin, done }: { plugin: PluginForm; done(): Promise<void> }) {
  const schema = plugin.settings?.schema as Schema | undefined;
  const fields = Object.entries(schema?.properties ?? {});
  const secret = fields.find(([, field]) => field.writeOnly);
  // Another way than a key, such as the AWS keys that the computer has already.
  const other = secret && fields.find(([, field]) => field.type === 'boolean');
  const [key, setKey] = useState('');
  const [without, setWithout] = useState(false);
  const { send, busy, problem } = useSend(async () => {
    if (secret) {
      await call(`/api/plugins/${plugin.id}/settings`, 'PUT', {
        ...plugin.settings?.values,
        ...(other && { [other[0]]: without }),
        ...(!without && { [secret[0]]: key }),
      });
    }
    await call('/api/setup', 'POST', {
      pluginId: plugin.id,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    await done();
  });
  return (
    <form className="card" onSubmit={(event) => void send(event)}>
      <h2>{plugin.name}</h2>
      <p>{plugin.description}</p>
      {schema?.help && <p>{schema.help}</p>}
      <Guide pluginId={plugin.id} />
      {other && (
        <label className="check">
          <input
            type="checkbox"
            checked={without}
            onChange={(event) => setWithout(event.target.checked)}
          />
          {other[1].title ?? other[0]}
        </label>
      )}
      {secret && !without && (
        <>
          {secret[1].help && (
            <p>
              <a href={secret[1].help} target="_blank" rel="noreferrer">
                {words.getKey(plugin.name)}
              </a>
            </p>
          )}
          <label>
            {secret[1].title ?? secret[0]}
            <input
              type="password"
              required
              autoComplete="off"
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
        </>
      )}
      <button type="submit" disabled={busy}>
        {busy ? words.checking : words.use(plugin.name)}
      </button>
      <Problem text={problem} />
    </form>
  );
}

/** Choosing an AI model. It is all that is left after the password. */
export function Setup({ done }: { done(): Promise<void> }) {
  const { value, problem } = useLoaded<PluginForm[]>('/api/plugins');
  const [cap, setCap] = useState('');
  const finish = async () => {
    if (cap) await call('/api/costs/cap', 'PUT', { cap: Number(cap) });
    await done();
  };
  return (
    <Page title={words.chooseAi}>
      <p>{words.free}</p>
      <p>{words.whatIsKey}</p>
      <Problem text={problem} />
      <label>
        {words.capOptional}
        <input
          type="number"
          min={0}
          step="any"
          value={cap}
          onChange={(event) => setCap(event.target.value)}
        />
      </label>
      {value
        ?.filter(({ type, state }) => type === 'models' && state === 'active')
        .map((plugin) => (
          <Choice key={plugin.id} plugin={plugin} done={finish} />
        ))}
    </Page>
  );
}

/** Nothing of the app is shown until the owner has signed in with their own password. */
export function Gate() {
  const { value, problem, reload } = useLoaded<SignInState>('/api/auth', 5000);
  const [code, setCode] = useState<string>();

  if (code) {
    return (
      <Page title={words.recoveryCode}>
        <p>{words.keepCode}</p>
        <p className="code">{code}</p>
        <button type="button" className="primary" onClick={() => setCode(undefined)}>
          {words.codeKept}
        </button>
      </Page>
    );
  }
  if (!value) return <p className="center">{problem ?? words.loading}</p>;
  if (!value.signedIn) return <SignIn hint={value.hint} done={reload} />;
  if (value.mustChange) {
    return (
      <NewPassword
        done={async (recoveryCode) => {
          setCode(recoveryCode);
          await reload();
        }}
      />
    );
  }
  return <App />;
}
