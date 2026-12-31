import type { Skill } from '@netro-runtime/contracts';

type Text = Pick<Skill, 'name' | 'description' | 'text' | 'files'>;

/** Instructions with the text of skills after them, for an agent that has no skills of its own. */
export function withSkills(instructions: string, skills: Text[]): string {
  const parts = skills.map(({ name, description, text, files }) => {
    const body = text.replace(/^\ufeff?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    // The same files that a model reads with a skill.
    const others = files.flatMap(({ path, text }) =>
      text !== undefined && /\.(md|markdown|txt)$/i.test(path) ? [`File ${path}:\n${text}`] : [],
    );
    return [`# ${name}`, description, body, ...others].filter(Boolean).join('\n\n');
  });
  return [instructions, ...parts].filter(Boolean).join('\n\n');
}
