import keys from '../../../docs/keys.md?raw';
import { Reply } from './Reply.js';
import { words } from './words.js';

/** The heading in docs/keys.md, by the id of the plugin. All Google services share one. */
const headings: Record<string, string> = {
  bedrock: 'AWS Bedrock',
  claude: 'Claude',
  discord: 'Discord',
  gemini: 'Gemini',
  github: 'GitHub',
  gmail: 'Google',
  ollama: 'Ollama',
  openai: 'OpenAI',
  slack: 'Slack',
  telegram: 'Telegram',
  web: 'Web search',
};

const sections = new Map(
  keys
    .replaceAll('\r\n', '\n')
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const end = section.indexOf('\n');
      return [section.slice(0, end).trim(), section.slice(end).trim()];
    }),
);

/**
 * The steps to get the key or account that a plugin needs, if there are any. For the gateway of
 * someone else, it is the section with its name.
 */
export const guideFor = (pluginId: string) =>
  sections.get(pluginId.startsWith('google-') ? 'Google' : (headings[pluginId] ?? pluginId));

/** Those steps, closed until the person wants them. */
export function Guide({ pluginId }: { pluginId: string }) {
  const text = guideFor(pluginId);
  if (!text) return null;
  return (
    <details className="guide">
      <summary>{words.stepByStep}</summary>
      <Reply text={text} />
    </details>
  );
}
