import type { Agent } from '@netro-runtime/contracts';
import type { Place, Sender } from '@netrobot/api';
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

/** The channels that others can read too, and which agent answers in each. */
export function Places({ agents }: { agents: Agent[] }) {
  const places = useLoaded<Place[]>('/api/places');
  const { reload } = places;
  useEffect(() => {
    const again = setInterval(() => void reload(), 5000);
    return () => clearInterval(again);
  }, [reload]);
  if (!places.value?.length) return null;
  const set = ({ channelId, placeId }: Place, change: { state?: string; agentId?: string }) =>
    void call(
      `/api/places/${encodeURIComponent(channelId)}/${encodeURIComponent(placeId)}`,
      'PUT',
      change,
    ).then(reload);
  return (
    <div className="card">
      <h3>{words.places}</h3>
      <p className="quiet">{words.placesHelp}</p>
      {places.value.map((place) => {
        const answers = place.agentId ?? agents[0]?.id ?? '';
        return (
          <div key={`${place.channelId}/${place.placeId}`} className="row">
            <span className="name" title={place.name}>
              {place.name}
            </span>
            <span className="badge">{words.placeState[place.state]}</span>
            <select
              aria-label={`${words.whoAnswers}: ${place.name}`}
              value={answers}
              onChange={(event) => set(place, { agentId: event.target.value })}
            >
              {agents.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            {place.state !== 'allowed' && (
              <button
                type="button"
                onClick={() =>
                  set(place, { state: 'allowed', ...(answers && { agentId: answers }) })
                }
              >
                {words.allowPlace}
              </button>
            )}
            {place.state !== 'blocked' && (
              <button type="button" onClick={() => set(place, { state: 'blocked' })}>
                {words.block}
              </button>
            )}
            <button type="button" className="danger" onClick={() => set(place, {})}>
              {words.forget}
            </button>
          </div>
        );
      })}
    </div>
  );
}
