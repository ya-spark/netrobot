import type { ArtefactRow } from '@netrobot/api';
import { lazy, Suspense, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Icon } from './Icon.js';
import { useWork } from './Libraries.js';
import { SlideView } from './SlideView.js';
import { words } from './words.js';

// The editor is large, and most screens do without it.
const Writing = lazy(() => import('./Writing.js'));

/** Sends a file as it is. */
export async function sendFile<T>(path: string, file: Blob): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  }).catch(() => {
    throw new Error(words.unreachable);
  });
  const reply = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (!response.ok) throw new Error(reply.message ?? words.failed);
  return reply;
}

/** Such as "5 minutes ago", and the day if it is longer ago. */
export function since(at: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return words.justNow;
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (minutes < 60) return format.format(-minutes, 'minute');
  if (minutes < 24 * 60) return format.format(-Math.round(minutes / 60), 'hour');
  if (minutes < 7 * 24 * 60) return format.format(-Math.round(minutes / 60 / 24), 'day');
  return new Date(at).toLocaleDateString();
}

type Kind = ArtefactRow['kind'];

/** Those that fit what was typed and chosen. */
export function fitting(
  all: ArtefactRow[],
  typed: string,
  folder: string | undefined,
  kind?: Kind,
) {
  const wanted = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((one) => {
    const text = `${one.name} ${one.folder} ${one.preview} ${one.changedBy}`.toLowerCase();
    return (
      (kind === undefined || one.kind === kind) &&
      (folder === undefined || one.folder === folder) &&
      wanted.every((word) => text.includes(word))
    );
  });
}

function List() {
  const { value, problem, reload } = useLoaded<ArtefactRow[]>('/api/artefacts', 5000);
  const [typed, setTyped] = useState('');
  const [folder, setFolder] = useState<string>();
  const [kind, setKind] = useState<Kind>();
  const { work, busy, shown } = useWork(reload);
  const all = value ?? [];
  const folders = [...new Set(all.map((one) => one.folder).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
  const chosen = folder !== undefined && folders.includes(folder) ? folder : undefined;
  const found = fitting(all, typed, chosen, kind);
  const make = (kind: Kind) =>
    void work(async () => {
      const made = await call<{ id: string }>('/api/artefacts', 'POST', {
        kind,
        ...(chosen && { folder: chosen }),
      });
      location.hash = `/artefacts/${made.id}`;
    });
  const bring = (file: File) =>
    void work(async () => {
      const query = new URLSearchParams({ name: file.name, ...(chosen && { folder: chosen }) });
      const made = await sendFile<{ id: string }>(`/api/artefacts/import?${query}`, file);
      location.hash = `/artefacts/${made.id}`;
    });
  return (
    <section className="wide">
      <div className="titled">
        <h1>{words.artefacts}</h1>
        <label className="button choose-file" title={words.importNote}>
          <Icon name="up" /> {busy ? words.working : words.importFile}
          <input
            type="file"
            accept=".docx,.pptx,.xlsx,.xlsm,.csv"
            disabled={busy}
            onChange={(event) => {
              const [file] = event.target.files ?? [];
              event.target.value = '';
              if (file) bring(file);
            }}
          />
        </label>
        <button type="button" className="primary" disabled={busy} onClick={() => make('document')}>
          <Icon name="plus" /> {words.newDocument}
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => make('slides')}>
          <Icon name="plus" /> {words.newSlides}
        </button>
        <button type="button" className="primary" disabled={busy} onClick={() => make('sheet')}>
          <Icon name="plus" /> {words.newSheet}
        </button>
      </div>
      <p className="quiet">{words.artefactsNote}</p>
      {problem && <p className="notice">{problem}</p>}
      {shown}
      {all.length > 0 && (
        <div className="filters">
          <input
            type="search"
            aria-label={words.findArtefact}
            placeholder={words.findArtefact}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <select
            aria-label={words.artefactKinds.all}
            value={kind ?? ''}
            onChange={(event) => setKind((event.target.value || undefined) as Kind | undefined)}
          >
            <option value="">{words.artefactKinds.all}</option>
            <option value="document">{words.artefactKinds.document}</option>
            <option value="slides">{words.artefactKinds.slides}</option>
            <option value="sheet">{words.artefactKinds.sheet}</option>
          </select>
          {folders.length > 0 &&
            [undefined, ...folders].map((one) => (
              <button
                key={one ?? ''}
                type="button"
                className="chip"
                aria-pressed={one === chosen}
                onClick={() => setFolder(one)}
              >
                {one ?? words.allFolders}
              </button>
            ))}
        </div>
      )}
      {value?.length === 0 && (
        <p className="empty">
          <Icon name="document" /> {words.noArtefacts}
        </p>
      )}
      {all.length > 0 && found.length === 0 && <p className="quiet">{words.nothingFound}</p>}
      <div className="papers">
        {found.map((one) => (
          <a key={one.id} href={`#/artefacts/${one.id}`}>
            {one.cover ? (
              <span className="cover" aria-hidden="true">
                <SlideView artefactId={one.id} deck={one.cover} slide={one.cover.slides[0]!} />
              </span>
            ) : (
              <span className="sheet" aria-hidden="true">
                {one.preview || words.emptyDocument}
              </span>
            )}
            <span className="under-sheet">
              <b className="with-icon">
                <Icon name={one.kind} /> {one.name}
              </b>
              <span className="quiet">
                {one.folder && `${one.folder} · `}
                {words.changedBy(one.changedBy, since(one.changedAt))}
              </span>
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}

/** What the person and their agents write, or one of these: `path` is what follows in the address. */
export function Artefacts({ path }: { path: string[] }) {
  const [id] = path;
  if (!id) return <List />;
  return (
    <Suspense fallback={<p className="center">{words.loading}</p>}>
      <Writing key={id} id={id} />
    </Suspense>
  );
}
