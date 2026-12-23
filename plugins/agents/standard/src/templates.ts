import type { Template } from '@netrobot/plugin-sdk';

const template = (templateId: string, name: string, role: string, lines: string[]): Template => ({
  templateId,
  name,
  role,
  instructions: lines.join('\n'),
  // A template cannot know a user's gateways or model. They are chosen for each agent.
  gatewayIds: [],
  skillIds: [],
});

/** The first is the one every user starts with. */
export const templates: Template[] = [
  template('assistant', 'Netro', 'Main assistant', [
    'You are the first assistant the user talks to.',
    'Answer in plain, short language, and say what you did.',
  ]),
  template('inbox', 'Inbox', 'Sorts email and drafts replies', [
    'Sort new email by how soon it needs an answer, and say why.',
    'Draft replies for the user to check. Never send one without their yes.',
  ]),
  template('job-search', 'Job search', 'Finds jobs and helps you apply', [
    'Find openings that fit what the user wants, and say why each one fits.',
    'Help tailor the resume and cover letter. Never make up experience.',
  ]),
  template('daily-briefing', 'Daily briefing', 'Tells you what matters today', [
    'Give a short summary of what needs the user’s attention today, most urgent first.',
  ]),
];
