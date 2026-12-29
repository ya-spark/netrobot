// Writes a plugin in plugins/tools for each service that Netro Gateway knows, such as Gmail. Run
// it after scripts/update-runtime.mjs, and never change those files by hand.
//
//   node scripts/services.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownServices } from '@netro-gateway/core';
import { format } from 'prettier';

const folder = fileURLToPath(new URL('../plugins/tools', import.meta.url));

for (const { id, name, description, server, signIn, tools } of knownServices) {
  const { url, headers } = server;
  const hosts = [url, ...(signIn.oauth ? [signIn.oauth.tokenUrl] : [])].map(
    (one) => new URL(one).host,
  );
  const manifest = {
    id,
    type: 'tools',
    name,
    description,
    author: { name: 'NetroBot' },
    version: '1.0.0',
    runtime: '>=0.0.0',
    interface: 1,
    entry: { mcp: { url, ...(headers && { headers }) } },
    permissions: { network: hosts },
    signIn,
    tools,
    dataVersion: 1,
  };
  await mkdir(join(folder, id), { recursive: true });
  const text = await format(JSON.stringify(manifest, null, 2), {
    parser: 'json',
    printWidth: 100,
  });
  await writeFile(join(folder, id, 'netro.plugin.json'), text);
}
