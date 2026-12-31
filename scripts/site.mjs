// Builds the GitHub Pages site from files in this repository into dist/site. It loads nothing
// from anywhere else, sets no cookies and has no scripts.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.argv[2] ?? join(root, 'dist', 'site');
const repo = 'https://github.com/ya-spark/netrobot';

const safe = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const style = `:root{color-scheme:light dark}body{font:1rem/1.6 system-ui,sans-serif;max-width:44rem;
margin:0 auto;padding:1rem}nav a{margin-right:1rem}pre{overflow-x:auto;padding:.75rem;
border:1px solid #8886;border-radius:6px}article{border:1px solid #8886;border-radius:8px;
padding:0 1rem;margin:1rem 0}.quiet{opacity:.75}`;

const page = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${safe(title)}</title>
<style>${style}</style>
</head>
<body>
<nav><a href="index.html">NetroBot</a><a href="start.html">Get started</a><a href="install.html">Install</a><a href="keys.html">Keys and accounts</a><a href="agents.html">Community agents</a><a href="${repo}">Code</a></nav>
<main>
${body}
</main>
</body>
</html>
`;

/** A guide, with its links turned into ones that work on the site. */
async function guide(name) {
  const text = await readFile(join(root, 'docs', `${name}.md`), 'utf8');
  const linked = text
    .replace(/\]\((start|install|keys)\.md\)/g, ']($1.html)')
    .replace(/\]\(\.\.\/([^)]+)\)/g, `](${repo}/blob/main/$1)`);
  return marked.parse(linked);
}

async function agents() {
  const folder = join(root, 'community', 'agents');
  const names = (await readdir(folder, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const cards = await Promise.all(
    names.map(async (name) => {
      const text = await readFile(join(folder, name, 'AGENT.md'), 'utf8');
      const found = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (!found) throw new Error(`community/agents/${name}/AGENT.md has no header`);
      const about = parse(found[1]);
      const skills = await readdir(join(folder, name, 'skills')).catch(() => []);
      const asks = [
        ...(about.tools ?? []).map((tool) => `the tool ${tool}`),
        ...skills.map((skill) => `the skill ${skill}`),
        ...(about.schedule
          ? [`a schedule (${about.schedule.cron}), off until you turn it on`]
          : []),
      ];
      return `<article>
<h2>${safe(about.name)}</h2>
<p>${safe(about.role ?? '')}</p>
<p class="quiet">By ${safe(about.author ?? 'unknown')}. Asks for: ${safe(asks.join(', ') || 'nothing')}.</p>
<p>It is in NetroBot under Plugins, Agents. In an older version, paste this link there:</p>
<pre>${repo}/tree/main/community/agents/${safe(name)}</pre>
</article>`;
    }),
  );
  return `<h1>Community agents</h1>
<p>An agent is only text. It arrives with no permissions, and you see it all before adding it. To share one, <a href="${repo}/blob/main/community/README.md">add it with a pull request</a>.</p>
${cards.join('\n')}`;
}

const home = `<h1>NetroBot</h1>
<p>An AI assistant that runs on your own computer. Create agents, connect your tools, and let them handle everyday work such as email.</p>
<ul>
<li>Sending and deleting wait for your approval.</li>
<li>Your data stays on your computer. No account, no server of ours, no usage data.</li>
<li>Works with Claude, OpenAI, Gemini, AWS Bedrock or a local model. You pay the AI company only for what you use.</li>
</ul>
<p><a href="install.html">Install NetroBot</a>, then follow <a href="start.html">your first ten minutes</a>.</p>
<pre>curl -fsSL https://raw.githubusercontent.com/ya-spark/netrobot/main/installer/install.sh | sh</pre>
<p class="quiet">Copyright (c) 2026 Yaseen M. All rights reserved. See the <a href="${repo}/blob/main/LICENSE">licence</a>.</p>`;

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const pages = {
  index: ['NetroBot', home],
  start: ['Get started - NetroBot', await guide('start')],
  install: ['Install - NetroBot', await guide('install')],
  keys: ['Keys and accounts - NetroBot', await guide('keys')],
  agents: ['Community agents - NetroBot', await agents()],
};
for (const [name, [title, body]] of Object.entries(pages)) {
  await writeFile(join(out, `${name}.html`), page(title, body));
}
console.log(`Made ${out}`);
