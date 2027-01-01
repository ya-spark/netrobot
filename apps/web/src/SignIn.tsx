import { SignInGate, useSend, WelcomePage } from '@netro-auth/core/pages';
import type { PluginForm } from '@netro-runtime/contracts';
import { type ReactNode, useState } from 'react';
import { call, useLoaded } from './api.js';
import { App } from './App.js';
import { Guide } from './Guide.js';
import { Logo } from './Logo.js';
import { useRoute } from './route.js';
import { ForWhom, Join } from './Visitor.js';
import { words } from './words.js';

const brand = (
  <>
    <Logo /> {words.name}
  </>
);

const Page = ({ title, children }: { title: string; children: ReactNode }) => (
  <WelcomePage brand={brand} title={title}>
    {children}
  </WelcomePage>
);

const Problem = ({ text }: { text: string | undefined }) =>
  text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null;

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

/** The platforms in one list. Only the details of the chosen one are asked for. */
export function Platforms({ plugins, done }: { plugins: PluginForm[]; done(): Promise<void> }) {
  const [id, setId] = useState('');
  const chosen = plugins.find((plugin) => plugin.id === id);
  return (
    <>
      <label>
        {words.platform}
        <select value={id} onChange={(event) => setId(event.target.value)}>
          <option value="" disabled>
            {words.choosePlatform}
          </option>
          {plugins.map((plugin) => (
            <option key={plugin.id} value={plugin.id}>
              {plugin.name}
            </option>
          ))}
        </select>
      </label>
      {/* The key makes a new form, so that a key typed for one platform never goes to another. */}
      {chosen && <Choice key={chosen.id} plugin={chosen} done={done} />}
      <p>{words.morePlatforms}</p>
    </>
  );
}

/** Choosing an AI platform. It is all that is left after the password. */
export function Setup({ done }: { done(): Promise<void> }) {
  const { value, problem } = useLoaded<PluginForm[]>('/api/plugins');
  return (
    <Page title={words.chooseAi}>
      <p>{words.free}</p>
      <p>{words.whatIsKey}</p>
      <Problem text={problem} />
      {value && (
        <Platforms
          plugins={value.filter(({ type, state }) => type === 'models' && state === 'active')}
          done={done}
        />
      )}
    </Page>
  );
}

/** Nothing of the app is shown until someone has signed in with their own password. */
export function Gate() {
  const [screen, token] = useRoute();
  if (screen === 'join' && token) return <Join key={token} token={token} brand={brand} />;
  return (
    <SignInGate brand={brand} forgot={words.forgot} recovery={words.keepCode}>
      <ForWhom owner={<App />} />
    </SignInGate>
  );
}
