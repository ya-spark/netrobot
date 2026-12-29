import type { Sender } from '@netrobot/contracts/api';
import { useEffect } from 'react';
import { call, useLoaded } from './api.js';
import { words } from './words.js';

/** Who has written from a phone, and who of them may talk to the agents. */
export function Senders() {
  const senders = useLoaded<Sender[]>('/api/senders');
  const { reload } = senders;
  useEffect(() => {
    const again = setInterval(() => void reload(), 5000);
    return () => clearInterval(again);
  }, [reload]);
  if (!senders.value?.length) return null;
  const set = (sender: Sender, state?: Sender['state']) =>
    void call(
      `/api/senders/${sender.channelId}/${sender.senderId}`,
      'PUT',
      state ? { state } : {},
    ).then(reload);
  return (
    <div className="card">
      <h3>{words.senders}</h3>
      <p className="quiet">{words.sendersHelp}</p>
      {senders.value.map((sender) => (
        <p key={`${sender.channelId}/${sender.senderId}`} className="row">
          <span className="name">
            {sender.name} ({sender.senderId}){' '}
            <span className="badge">{words.senderState[sender.state]}</span>
          </span>
          {sender.state !== 'owner' && (
            <button type="button" onClick={() => set(sender, 'owner')}>
              {words.thisIsMe}
            </button>
          )}{' '}
          {sender.state !== 'allowed' && (
            <button type="button" onClick={() => set(sender, 'allowed')}>
              {words.letIn}
            </button>
          )}{' '}
          {sender.state !== 'blocked' && (
            <button type="button" onClick={() => set(sender, 'blocked')}>
              {words.block}
            </button>
          )}{' '}
          <button type="button" className="danger" onClick={() => set(sender)}>
            {words.forget}
          </button>
        </p>
      ))}
    </div>
  );
}
