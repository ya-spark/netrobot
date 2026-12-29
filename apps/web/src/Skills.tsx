import type { Agent, Skill, SkillPreview } from '@netro-runtime/contracts';
import { type FormEvent, useState } from 'react';
import { call, useLoaded } from './api.js';
import { Fold } from './Fold.js';
import { words } from './words.js';

type Draft = Pick<Skill, 'name' | 'description' | 'text' | 'files'> & { id?: string };

/** A file as the server takes it. */
async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

function Choose(props: { agents: Agent[]; chosen: string[]; change(chosen: string[]): void }) {
  const { agents, chosen, change } = props;
  return (
    <fieldset>
      <legend>{words.givenTo}</legend>
      {agents.map(({ id, name }) => (
        <label key={id} className="check">
          <input
            type="checkbox"
            checked={chosen.includes(id)}
            onChange={(event) =>
              change(event.target.checked ? [...chosen, id] : chosen.filter((item) => item !== id))
            }
          />
          {name}
        </label>
      ))}
    </fieldset>
  );
}

/** A skill the person writes or edits. */
function SkillForm(props: { skill?: Skill; agents: Agent[]; done(): Promise<void> }) {
  const { skill, agents, done } = props;
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [text, setText] = useState(skill?.text ?? '');
  // Until the person ticks something, show who has it now.
  const [ticked, setTicked] = useState<string[]>();
  const chosen =
    ticked ??
    agents.filter(({ skillIds }) => skill && skillIds.includes(skill.id)).map(({ id }) => id);
  const [problem, setProblem] = useState<string>();

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
      await done();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  function save(event: FormEvent) {
    event.preventDefault();
    const draft: Draft = {
      ...(skill && { id: skill.id }),
      name,
      description,
      text,
      files:
        skill?.files.map(({ path, text }) => ({ path, ...(text !== undefined && { text }) })) ?? [],
    };
    void work(async () => {
      await call('/api/skills', 'PUT', {
        skill: draft,
        agentIds: chosen,
        ...(skill && { from: skill.madeBy === 'community' ? 'community' : 'person' }),
      });
      if (!skill) {
        setName('');
        setDescription('');
        setText('');
        setTicked(undefined);
      }
    });
  }

  return (
    <Fold title={skill?.name ?? words.writeSkill} about={skill?.description}>
      <form onSubmit={save}>
        <label>
          {words.skillName}
          <input required value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          {words.skillAbout}
          <input value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <label>
          {words.skillText}
          <textarea
            required
            rows={6}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <Choose agents={agents} chosen={chosen} change={setTicked} />
        <button type="submit">{skill ? words.save : words.create}</button>
        {skill && (
          <button
            type="button"
            className="danger"
            onClick={() => void work(() => call(`/api/skills/${skill.id}`, 'DELETE'))}
          >
            {words.forget}
          </button>
        )}
        {problem && <p className="notice">{problem}</p>}
      </form>
    </Fold>
  );
}

/** A skill from someone else, read in full before it is added. */
function Import({ agents, done }: { agents: Agent[]; done(): Promise<void> }) {
  const [link, setLink] = useState('');
  const [read, setRead] = useState<SkillPreview>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [problem, setProblem] = useState<string>();

  const work = async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };
  const show = async (from: object) => {
    setRead(undefined);
    setChosen([]);
    setRead(await call<SkillPreview>('/api/skills/read', 'POST', from));
  };

  return (
    <Fold title={words.addSkill}>
      <label>
        {words.skillFile}
        <input
          type="file"
          accept=".md,.zip"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void work(async () => show({ name: file.name, file: await base64(file) }));
          }}
        />
      </label>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void work(() => show({ link }));
        }}
      >
        <label>
          {words.skillLink}
          <input
            type="url"
            required
            value={link}
            onChange={(event) => setLink(event.target.value)}
          />
        </label>
        <button type="submit">{words.readIt}</button>
      </form>
      {read && (
        <>
          <h3>{read.name}</h3>
          <p>{read.description}</p>
          <p className="quiet">{words.writtenBy(read.author)}</p>
          {read.warnings.map((warning) => (
            <p key={warning} className="notice">
              {warning}
            </p>
          ))}
          <pre>{read.shown[0]}</pre>
          {read.files.map((file, index) => (
            <details key={file.path}>
              <summary>{file.path}</summary>
              {file.text === undefined ? (
                <p>{words.notText}</p>
              ) : (
                <pre>{read.shown[index + 1]}</pre>
              )}
            </details>
          ))}
          {read.replaces && (
            <details>
              <summary>{words.replaces}</summary>
              <pre>{read.replaces.shown}</pre>
            </details>
          )}
          <Choose agents={agents} chosen={chosen} change={setChosen} />
          <button
            type="button"
            className="primary"
            onClick={() =>
              void work(async () => {
                const { name, description, text, files, replaces } = read;
                const skill = {
                  ...(replaces && { id: replaces.id }),
                  name,
                  description,
                  text,
                  files,
                };
                await call('/api/skills', 'PUT', { skill, agentIds: chosen, from: 'community' });
                setRead(undefined);
                setLink('');
                await done();
              })
            }
          >
            {words.add}
          </button>
        </>
      )}
      {problem && <p className="notice">{problem}</p>}
    </Fold>
  );
}

export function SkillsScreen({ agents, reload }: { agents: Agent[]; reload(): Promise<void> }) {
  const skills = useLoaded<Skill[]>('/api/skills');
  const done = async () => {
    await Promise.all([skills.reload(), reload()]);
  };
  return (
    <section>
      <h1>{words.skills}</h1>
      <p className="quiet">{words.skillsNote}</p>
      {skills.problem && <p className="notice">{skills.problem}</p>}
      <SkillForm agents={agents} done={done} />
      <Import agents={agents} done={done} />
      {skills.value && skills.value.length > 0 && <h2>{words.yourSkills}</h2>}
      {skills.value?.map((skill) => (
        <SkillForm key={skill.id} skill={skill} agents={agents} done={done} />
      ))}
    </section>
  );
}
