import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('the site lists every community agent and loads nothing from elsewhere', async () => {
  const out = await mkdtemp(join(tmpdir(), 'netrobot-site-'));
  const root = fileURLToPath(new URL('..', import.meta.url));
  execFileSync(process.execPath, [join(root, 'scripts', 'site.mjs'), out]);
  const listed = await readFile(join(out, 'agents.html'), 'utf8');
  for (const name of await readdir(join(root, 'community', 'agents'))) {
    expect(listed).toContain(`community/agents/${name}`);
  }
  for (const file of await readdir(out)) {
    const page = await readFile(join(out, file), 'utf8');
    expect(page).not.toMatch(/<(script|img|iframe|link|video)\b/i);
  }
  await rm(out, { recursive: true });
});
