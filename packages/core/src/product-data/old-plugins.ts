import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { manifestFile } from '@netro-runtime/contracts';
import type { DataFolder } from '@netro-runtime/core';

const oldFile = 'netrobot.plugin.json';

const read = (path: string) =>
  readFile(path, 'utf8')
    .then((text) => JSON.parse(text) as Record<string, unknown>)
    .catch(() => undefined);

/**
 * Plugins and MCP servers that were added before their details moved to "netro.plugin.json" get
 * that file too. The old one stays, so that an earlier version still finds them.
 */
export async function bringOldPlugins({ plugins }: DataFolder): Promise<void> {
  const folders = async (path: string) =>
    (await readdir(path, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => name);
  for (const type of await folders(plugins)) {
    for (const name of await folders(join(plugins, type))) {
      const before = join(plugins, type, name);
      const old = await read(join(before, oldFile));
      const now = join(plugins, type === 'runtime' ? 'framework' : type, name);
      if (!old || (await read(join(now, manifestFile)))) continue;
      if (now !== before) await cp(before, now, { recursive: true });
      const { netrobot: _, permissions, ...rest } = old;
      const use = (permissions as { use?: string[] } | undefined)?.use;
      const manifest = {
        ...rest,
        type: rest.type === 'runtime' ? 'framework' : rest.type,
        // The old file said which NetroBot it works with, which says nothing about the runtime.
        runtime: '>=0.0.0',
        permissions: {
          ...(permissions as object | undefined),
          ...(use && { use: use.map((one) => (one === 'runtime' ? 'framework' : one)) }),
        },
      };
      await writeFile(join(now, manifestFile), JSON.stringify(manifest, null, 2));
    }
  }
}
