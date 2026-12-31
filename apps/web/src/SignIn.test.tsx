import type { PluginForm } from '@netro-runtime/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Platforms } from './SignIn.js';

const platform = (id: string, name: string) =>
  ({
    id,
    name,
    type: 'models',
    state: 'active',
    description: `About ${name}`,
    settings: {
      schema: { properties: { apiKey: { type: 'string', writeOnly: true } } },
      values: {},
    },
  }) as unknown as PluginForm;

it('lists the AI platforms in one dropdown, and asks for no key before one is chosen', () => {
  const shown = renderToStaticMarkup(
    <Platforms
      plugins={[platform('claude', 'Claude'), platform('openai', 'OpenAI')]}
      done={() => Promise.resolve()}
    />,
  );
  expect(shown.match(/<select/g)).toHaveLength(1);
  expect(shown).toContain('<option value="claude">Claude</option>');
  expect(shown).toContain('<option value="openai">OpenAI</option>');
  expect(shown).not.toContain('<form');
  expect(shown).not.toContain('type="password"');
});
