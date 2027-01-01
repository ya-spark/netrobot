import type { Brand, Template } from '@netrobot/api';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Drop } from './Drop.js';
import { Icon } from './Icon.js';
import { words } from './words.js';

const kinds = ['document', 'slides', 'sheet'] as const;

/** Everything that something new can start from. */
export function NewMenu(props: {
  make(kind: Template['kind']): void;
  /** Reads a file into a template. */
  bring(file: File): void;
}) {
  const { value, reload } = useLoaded<Template[]>('/api/artefacts/templates');
  const group = (isOwn: boolean) => value?.filter((one) => one.isOwn === isOwn) ?? [];
  return (
    <Drop icon="plus" label={words.newArtefact} closes onOpen={() => void reload()}>
      {kinds.map((kind) => (
        <button key={kind} type="button" className="plain" onClick={() => props.make(kind)}>
          <Icon name={kind} /> {words.newOnes[kind]}
        </button>
      ))}
      {[true, false].map(
        (isOwn) =>
          group(isOwn).length > 0 && (
            <div key={String(isOwn)} className="of-templates">
              <h3>{isOwn ? words.ownTemplates : words.startingTemplates}</h3>
              {group(isOwn).map(({ id, kind, name, about }) => (
                <a
                  key={id}
                  className="button plain"
                  href={`#/artefacts/from/${id}`}
                  title={about || undefined}
                >
                  <Icon name={kind} /> {name}
                </a>
              ))}
            </div>
          ),
      )}
      <hr />
      <label className="button plain choose-file" title={words.templateFileNote}>
        <Icon name="up" /> {words.templateFile}
        <input
          type="file"
          accept=".docx,.pptx,.xlsx,.xlsm"
          onChange={(event) => {
            const [file] = event.target.files ?? [];
            event.target.value = '';
            if (file) props.bring(file);
          }}
        />
      </label>
    </Drop>
  );
}

const today = () => new Date().toLocaleDateString('en-GB', { dateStyle: 'long' });

/** Asks what goes in the places of a template, and makes something from it. */
export function FromTemplate({ id }: { id: string }) {
  const templates = useLoaded<Template[]>('/api/artefacts/templates');
  const brands = useLoaded<Brand[]>('/api/brands');
  const [fill, setFill] = useState<Record<string, string>>({});
  const [brandId, setBrandId] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const found = templates.value?.find((one) => one.id === id);
  if (!found) {
    return (
      <section>
        <p>{templates.value ? words.noTemplate : (templates.problem ?? words.loading)}</p>
        <a href="#/artefacts">{words.artefacts}</a>
      </section>
    );
  }
  const { name, about, kind, fields, isOwn } = found;
  const usual = isOwn ? '' : (brands.value?.find((one) => one.isUsual)?.id ?? 'none');
  const chosen = brandId ?? usual;
  const given = (field: string) => fill[field] ?? (field.toLowerCase() === 'date' ? today() : '');
  const make = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(undefined);
    try {
      const made = await call<{ id: string }>('/api/artefacts', 'POST', {
        template: id,
        fill: Object.fromEntries(
          fields.map((field) => [field, given(field).trim()]).filter(([, value]) => value),
        ),
        ...(chosen !== '' && { brandId: chosen === 'none' ? null : chosen }),
      });
      location.hash = `/artefacts/${made.id}`;
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
    }
  };
  return (
    <section>
      <p>
        <a href="#/artefacts">‹ {words.artefacts}</a>
      </p>
      <h1 className="with-icon">
        <Icon name={kind} /> {name}
      </h1>
      {about && <p className="quiet">{about}</p>}
      <form className="card" onSubmit={(event) => void make(event)}>
        {fields.map((field, at) => (
          <label key={field}>
            {field}
            <input
              autoFocus={at === 0}
              maxLength={500}
              value={given(field)}
              onChange={(event) => setFill({ ...fill, [field]: event.target.value })}
            />
          </label>
        ))}
        {fields.length > 0 && <p className="quiet">{words.fillLater}</p>}
        {(brands.value?.length ?? 0) > 0 && (
          <label>
            {words.brand}
            <select value={chosen} onChange={(event) => setBrandId(event.target.value)}>
              {isOwn && <option value="">{words.asInTemplate}</option>}
              {brands.value!.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
              <option value="none">{words.noBrand}</option>
            </select>
          </label>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {words.makeIt}
        </button>
        {isOwn && (
          <a className="button" href={`#/artefacts/${id}`}>
            {words.changeTemplate}
          </a>
        )}
        {problem && (
          <p className="notice" role="alert">
            {problem}
          </p>
        )}
      </form>
    </section>
  );
}
