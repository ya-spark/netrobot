import type { Profile } from '@netrobot/api';
import { type FormEvent, useContext, useState } from 'react';
import { call, useLoaded } from './api.js';
import { MainId } from './Avatar.js';
import { NetroMemory } from './Memory.js';
import { Tabs } from './Tabs.js';
import { words } from './words.js';

type Text = 'about' | 'personality' | 'rules';
const most: Record<Text, number> = { about: 1000, personality: 500, rules: 2000 };

/** What the person changes on one of the tabs. Only that part is saved. */
function useProfile<Part extends keyof Profile>(saved: Pick<Profile, Part>) {
  const [now, setNow] = useState(saved);
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);
  const change = (part: Partial<Pick<Profile, Part>>) => {
    setDone(false);
    setNow({ ...now, ...part });
  };
  async function save(event: FormEvent) {
    event.preventDefault();
    setProblem(undefined);
    setDone(false);
    try {
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      await call('/api/profile', 'PUT', { ...now, timeZone });
      setDone(true);
    } catch (error) {
      setProblem((error as Error).message);
    }
  }
  const foot = (
    <>
      <button type="submit">{words.save}</button> {done && <span role="status">{words.saved}</span>}
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </>
  );
  return { now, change, save, foot };
}

const Long = (props: { part: Text; label: string; text: string; change(text: string): void }) => (
  <label>
    {props.label}
    <textarea
      rows={props.part === 'personality' ? 3 : 5}
      maxLength={most[props.part]}
      placeholder={words.profileExamples[props.part]}
      value={props.text}
      onChange={(event) => props.change(event.target.value)}
    />
  </label>
);

function AboutYou({ saved: { about } }: { saved: Profile }) {
  const { now, change, save, foot } = useProfile({ about });
  return (
    <form onSubmit={(event) => void save(event)}>
      <div className="card">
        <Long
          part="about"
          label={words.aboutYou}
          text={now.about}
          change={(text) => change({ about: text })}
        />
        <p className="quiet">
          {words.aboutYouNote} <a href="#/profile/netro">{words.openNetroMemory}</a>
        </p>
      </div>
      {foot}
    </form>
  );
}

function HowNetroIs({ saved }: { saved: Profile }) {
  const { personality, rules, checkIn, tips } = saved;
  const { now, change, save, foot } = useProfile({ personality, rules, checkIn, tips });
  return (
    <form onSubmit={(event) => void save(event)}>
      <div className="card">
        <Long
          part="personality"
          label={words.personality}
          text={now.personality}
          change={(text) => change({ personality: text })}
        />
        <Long
          part="rules"
          label={words.rules}
          text={now.rules}
          change={(text) => change({ rules: text })}
        />
        <p className="quiet">
          {words.rulesNote} <a href="#/permissions">{words.permissions}</a>
        </p>
      </div>
      <h2>{words.checkIns}</h2>
      <div className="card">
        <label className="check">
          <input
            type="checkbox"
            checked={now.checkIn !== null}
            onChange={(event) => change({ checkIn: event.target.checked ? '08:00' : null })}
          />
          {words.morningSummary}
        </label>
        {now.checkIn !== null && (
          <label>
            {words.time}
            <input
              type="time"
              required
              value={now.checkIn}
              onChange={(event) => change({ checkIn: event.target.value })}
            />
          </label>
        )}
        <p className="quiet">{words.morningNote}</p>
        <label className="check">
          <input
            type="checkbox"
            checked={now.tips}
            onChange={(event) => change({ tips: event.target.checked })}
          />
          {words.showTips}
        </label>
      </div>
      {foot}
    </form>
  );
}

/** Who the person is, and how Netro is, with all that only Netro knows of them. */
export function ProfileScreen({ tab }: { tab: string | undefined }) {
  const { value, problem } = useLoaded<Profile>('/api/profile');
  const mainId = useContext(MainId);
  const now = tab === 'netro' ? 'netro' : 'you';
  return (
    <section className="profile">
      <h1>{words.profile}</h1>
      <p className="quiet">{words.profileNote}</p>
      <Tabs
        screen="profile"
        tabs={[
          ['you', words.aboutYou],
          ['netro', 'Netro'],
        ]}
        now={now}
      />
      {problem && <p className="notice">{problem}</p>}
      {now === 'netro' && mainId && <NetroMemory mainId={mainId} />}
      {/* Both stay, so that what is typed is still there after a look at the other. */}
      {value && (
        <>
          <div hidden={now !== 'you'}>
            <AboutYou saved={value} />
          </div>
          <div hidden={now !== 'netro'}>
            <h2>{words.howNetroIs}</h2>
            <HowNetroIs saved={value} />
          </div>
        </>
      )}
    </section>
  );
}
