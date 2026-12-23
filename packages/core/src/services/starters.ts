import type { Id, Scope, Skill } from '@netrobot/contracts';
import type { Database } from '../data/database.js';
import { getOption, setOption } from '../data/options.js';
import type { Plugins } from '../plugins.js';
import type { MainAgent } from './main-agent.js';
import type { Scheduler } from './scheduler.js';

const option = 'starterSkills';
const news = 'Daily news';

type Starter = Pick<Skill, 'name' | 'description' | 'text'>;
const skill = (name: string, description: string, lines: string[]): Starter => ({
  name,
  description,
  text: lines.join('\n'),
});

/**
 * What a new user can use from the first day. Every agent with a skill reads all of it in every
 * chat, so each one is short.
 */
export const starters: Starter[] = [
  skill(news, 'A short news update, with links', [
    'Use this when the user asks for the news, or a schedule does.',
    '- Cover the topics and places the user cares about, as far as you know them. If you know none, give the main world news, and ask at the end what to follow.',
    '- Search the web for news of the last day. If searching does not work, read https://feeds.bbci.co.uk/news/rss.xml instead, or the "world", "business" or "technology" feed, such as https://feeds.bbci.co.uk/news/technology/rss.xml.',
    '- Give 5 to 8 items, the most important first. For each: a bold headline, one or two sentences, and a link to where you read it.',
    '- Report only what you read just now, never news from memory. If you could read nothing, say so and why. If you have no tool for the web, say that the user can give you the "Web" gateway on the Agents page.',
    '- If the user wants it every day, say that "Daily news" is ready on the Schedules page and only has to be resumed.',
  ]),
  skill('Resume writer', 'Fits your resume to a job description, using only true facts', [
    'Use this when the user wants a resume, or wants one fitted to a job.',
    '1. Get the job description: from the chat, a file, or a link you can read. If a link does not open, ask the user to paste the text.',
    '2. Gather the facts about the user: what you know about them, this chat, and any resume or document they gave you. You need contact details, jobs with employers and dates, education, skills and results. If important ones are missing, ask for them in one short list and wait. An old resume is the quickest answer.',
    '3. Write the resume: name and contact details, a summary of 2 or 3 lines, experience with the newest first, skills, education. Put what matters for this job first, and use the words of the job description where they are true of the user. Keep it to one page, or two for a long career. Plain headings and bullets, no tables, so that hiring software can read it.',
    '4. After it, list briefly which main requirements it meets, and which it does not show.',
    'Never invent or stretch anything: no employer, title, date, degree, skill or number the user did not give. Where a fact is missing, write [add: what is missing] and point it out. If a requirement is not met, say so instead of hinting that it is.',
  ]),
  skill('Cover letter', 'A one-page letter for one job', [
    'Use this when the user wants a cover letter.',
    '- You need the job description and the facts about the user, such as their resume. Ask for what is missing.',
    '- Write 250 to 350 words: why this job, two or three real examples that match what it asks for, and a short close. Sound like a person, with no stock phrases.',
    '- Never invent experience, results or reasons. Leave [add: …] where the user has to fill something in.',
  ]),
  skill('Email writer', 'Drafts an email or a reply', [
    'Use this when the user wants an email or a message written.',
    '- Start with the point, keep it short, and match how formal the situation is. Give a subject line for a new email.',
    '- For a reply, answer everything that was asked. Never make up facts, dates or promises. Leave [add: …] instead.',
    '- Show the draft first. Send it only when the user asks you to.',
  ]),
  skill('Summarizer', 'The main points of a page, a document or notes', [
    'Use this when the user wants something summed up, such as a link, a file, a long email or meeting notes.',
    '- Begin with one sentence that says what matters most, then 3 to 7 bullets.',
    '- For a meeting, list what was decided, and what is to be done with who and by when.',
    '- Keep names, numbers and dates exact. Say so if part of it could not be read, and keep your own view apart from what it says.',
  ]),
  skill('Day planner', 'Turns a list of things to do into a plan', [
    'Use this when the user wants to plan a day or a week.',
    '- Ask for what is to be done, fixed times and deadlines, unless you know them.',
    '- Put what is urgent or due first, the hardest work where the user has most energy, and leave breaks and some free time. Guess how long each thing takes, and say that it is a guess.',
    '- If it does not all fit, say so, and suggest what to move or drop.',
  ]),
];

export interface StartersOptions {
  db: Database;
  plugins: () => Plugins;
  scheduler: Scheduler;
  main: MainAgent;
}

/** The skills every user starts with. From then on they are the user's own. */
export class Starters {
  constructor(private readonly options: StartersOptions) {}

  /** Once for each workspace, so that a skill the user deleted does not come back. */
  async add(scope: Scope, timeZone: string): Promise<void> {
    const { db, main, scheduler } = this.options;
    const { workspaceId } = scope;
    if ((await getOption(db, workspaceId, option)) !== undefined) return;
    const agents = await this.options.plugins().use('agents');
    const id = (await main.id(workspaceId)) ?? (await getOption<Id>(db, workspaceId, 'firstAgent'));
    const agent = id === undefined ? undefined : await agents.get(scope, id);

    const before = await agents.skills(scope);
    const added: Id[] = [];
    for (const starter of starters) {
      // One of the same name is the user's own, and is left as it is.
      if (before.some(({ name }) => name === starter.name)) continue;
      const saved = await agents.saveSkill(scope, { ...starter, files: [], madeBy: 'person' });
      added.push(saved.id);
    }
    if (agent) {
      await agents.update(scope, agent.id, { skillIds: [...agent.skillIds, ...added] });
      // Only makes it ready to choose. An agent that is there already is not given more access.
      await main.web(scope);
      if (!(await scheduler.list(scope)).some(({ rule }) => rule.name === news)) {
        await scheduler.save(scope, {
          name: news,
          on: { type: 'time', cron: '0 8 * * *', timeZone },
          start: { type: 'agent', agentId: agent.id, text: 'Give me today’s news.' },
          paused: true,
        });
      }
    }
    await setOption(db, workspaceId, option, true);
  }
}
