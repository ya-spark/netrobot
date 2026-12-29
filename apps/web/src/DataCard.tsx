import type { Backups, BackupSettings } from '@netrobot/contracts';
import type { UpdateState } from '@netrobot/contracts/api';
import { useState } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

function useWork(reload: () => Promise<void>) {
  const [note, setNote] = useState<string>();
  const work = async (run: () => Promise<unknown>, done?: string) => {
    setNote(words.working);
    try {
      await run();
      setNote(done);
      await reload();
    } catch (error) {
      setNote((error as Error).message);
    }
  };
  return { note, work };
}

function BackupForm({ saved, reload }: { saved: Backups; reload(): Promise<void> }) {
  const [settings, setSettings] = useState<BackupSettings>({
    every: saved.every,
    to: saved.to,
    keep: saved.keep,
  });
  const { note, work } = useWork(reload);
  return (
    <div className="card">
      <h2>{words.backups}</h2>
      <p className="quiet">{words.backupWhy}</p>
      <label>
        {words.backupEvery}
        <select
          value={settings.every}
          onChange={(e) =>
            setSettings({ ...settings, every: e.target.value as BackupSettings['every'] })
          }
        >
          <option value="off">{words.never}</option>
          <option value="day">{words.everyDay}</option>
          <option value="week">{words.everyWeek}</option>
        </select>
      </label>
      <label>
        {words.backupFolder}
        <input
          value={settings.to}
          onChange={(e) => setSettings({ ...settings, to: e.target.value })}
        />
      </label>
      <label>
        {words.backupKeep}
        <input
          type="number"
          min={1}
          max={100}
          value={settings.keep}
          onChange={(e) => setSettings({ ...settings, keep: Number(e.target.value) })}
        />
      </label>
      <p>
        <button
          type="button"
          className="primary"
          onClick={() => void work(() => call('/api/backups', 'PUT', settings), words.saved)}
        >
          {words.save}
        </button>{' '}
        <button type="button" onClick={() => void work(() => call('/api/backups', 'POST'))}>
          {words.backupNow}
        </button>
      </p>
      {saved.last?.problem && <p className="notice">{saved.last.problem}</p>}
      {saved.found.slice(0, 5).map((file) => (
        <p key={file} className="row">
          <code>{file}</code>{' '}
          <button
            type="button"
            onClick={() => {
              if (!confirm(words.confirmRestore)) return;
              void work(() =>
                call('/api/backups/restore', 'POST', { file }).then(() => location.reload()),
              );
            }}
          >
            {words.restore}
          </button>
        </p>
      ))}
      {note && <p role="status">{note}</p>}
    </div>
  );
}

export function UpdateCard() {
  const state = useLoaded<UpdateState>('/api/updates');
  const { note, work } = useWork(state.reload);
  if (!state.value) return null;
  const { check, channel, version, newer, previous, canInstall, restart, breaks, problem } =
    state.value;
  const choose = (change: Partial<Pick<UpdateState, 'check' | 'channel'>>) =>
    void work(() => call('/api/updates', 'PUT', { check, channel, ...change }));
  return (
    <div className="card">
      <h2>{words.updates}</h2>
      <p>{words.thisVersion(version)}</p>
      <label className="check">
        <input
          type="checkbox"
          checked={check}
          onChange={(e) => choose({ check: e.target.checked })}
        />
        {words.lookForUpdates}
      </label>
      <label>
        {words.channel}
        <select value={channel} onChange={(e) => choose({ channel: e.target.value as 'beta' })}>
          <option value="stable">{words.stable}</option>
          <option value="beta">{words.beta}</option>
        </select>
      </label>
      {newer && !restart && (
        <>
          <p className="notice">{words.newer(newer)}</p>
          {breaks.length > 0 && <p className="notice">{words.breaks(breaks.join(', '))}</p>}
          {canInstall ? (
            <button
              type="button"
              className="primary"
              onClick={() =>
                void work(() =>
                  call('/api/updates/install', 'POST', {
                    version: newer,
                    anyway: breaks.length > 0,
                  }),
                )
              }
            >
              {words.update}
            </button>
          ) : (
            <p className="quiet">{words.updateByHand}</p>
          )}
        </>
      )}
      {restart && <p className="notice">{words.reopen}</p>}
      {previous && (
        <button
          type="button"
          onClick={() => {
            if (!confirm(words.confirmBack(previous))) return;
            void work(() => call('/api/updates/back', 'POST'), words.reopen);
          }}
        >
          {words.goBackTo(previous)}
        </button>
      )}
      {problem && <p className="quiet">{problem}</p>}
      {note && <p role="status">{note}</p>}
    </div>
  );
}

export function BackupCard() {
  const { value, reload } = useLoaded<Backups>('/api/backups');
  return value ? <BackupForm saved={value} reload={reload} /> : null;
}
