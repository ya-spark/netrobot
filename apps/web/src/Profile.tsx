import type { Profile } from '@netrobot/contracts/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

function ProfileForm({ saved, reload }: { saved: Profile; reload(): Promise<void> }) {
  const [now, setNow] = useState(saved);
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);
  const change = (part: Partial<Profile>) => {
    setDone(false);
    setNow({ ...now, ...part });
  };
  const here = saved.name !== '';

  async function save(event: FormEvent) {
    event.preventDefault();
    setProblem(undefined);
    setDone(false);
    const { name, checkIn, ...rest } = now;
    try {
      await call('/api/profile', 'PUT', {
        ...rest,
        // Without the main assistant there is nothing to name, and nobody to write a summary.
        ...(here && { name, checkIn }),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      setDone(true);
      await reload();
    } catch (error) {
      setProblem((error as Error).message);
    }
  }

  const long = (part: 'about' | 'personality' | 'rules', label: string, most: number) => (
    <label>
      {label}
      <textarea
        rows={part === 'rules' ? 5 : 3}
        maxLength={most}
        placeholder={words.profileExamples[part]}
        value={now[part]}
        onChange={(event) => change({ [part]: event.target.value })}
      />
    </label>
  );

  return (
    <form onSubmit={(event) => void save(event)}>
      <div className="card">
        {long('about', words.aboutYou, 1000)}
        <p className="quiet">{words.aboutYouNote}</p>
      </div>
      <h2>{words.yourAssistant}</h2>
      <div className="card">
        {here && (
          <label>
            {words.agentName}
            <input
              required
              maxLength={40}
              value={now.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </label>
        )}
        {long('personality', words.personality, 500)}
        {long('rules', words.rules, 2000)}
        <p className="quiet">
          {words.rulesNote} <a href="#/permissions">{words.permissions}</a>
        </p>
      </div>
      <h2>{words.checkIns}</h2>
      <div className="card">
        {here && (
          <>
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
          </>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={now.tips}
            onChange={(event) => change({ tips: event.target.checked })}
          />
          {words.showTips}
        </label>
      </div>
      <button type="submit">{words.save}</button> {done && <span role="status">{words.saved}</span>}
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

export function ProfileScreen({ reload }: { reload(): Promise<void> }) {
  const { value, problem } = useLoaded<Profile>('/api/profile');
  return (
    <section>
      <h1>{words.profile}</h1>
      <p className="quiet">{words.profileNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {value && <ProfileForm saved={value} reload={reload} />}
    </section>
  );
}
