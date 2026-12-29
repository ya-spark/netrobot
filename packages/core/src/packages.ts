import { readdir, readFile, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkManifest,
  interfaceVersion,
  type Manifest,
  manifestFile,
  pluginTypes,
  runtimeVersion,
} from '@netrobot/contracts';
import semver from 'semver';
import { settingsProblem } from './services/settings.js';

/** A plugin on disk that can be started. */
export interface PluginPackage {
  manifest: Manifest;
  folder: string;
  /** Comes with the product, so it runs in the main process. */
  bundled: boolean;
}

export interface BadPackage {
  folder: string;
  /** What is wrong, in plain words. */
  problems: string[];
}

export interface ReadOptions {
  bundled: boolean;
  /** Of the runtime. Only a test uses another one. */
  version?: string;
}

/** Reads a plugin's details and checks them, without running any of its code. */
export async function readPackage(
  folder: string,
  { bundled, version = runtimeVersion }: ReadOptions,
): Promise<PluginPackage | BadPackage> {
  const bad = (...problems: string[]) => ({ folder, problems });
  let content: unknown;
  try {
    content = JSON.parse(await readFile(join(folder, manifestFile), 'utf8'));
  } catch (error) {
    return bad(
      error instanceof SyntaxError
        ? `${manifestFile} is not valid JSON.`
        : `${manifestFile} cannot be read.`,
    );
  }
  const checked = checkManifest(content);
  if (!checked.ok) return bad(...checked.problems);
  const { manifest } = checked;

  if (!semver.satisfies(version, manifest.runtime, { includePrerelease: true })) {
    return bad(
      `${manifest.name} works with version ${manifest.runtime} of the runtime, and this is ${version}.`,
    );
  }
  if (manifest.interface !== interfaceVersion) {
    return bad(
      `${manifest.name} uses version ${manifest.interface} of the plugin interface, and this runtime uses version ${interfaceVersion}.`,
    );
  }
  const problem = settingsProblem(manifest);
  if (problem) return bad(problem);
  if (typeof manifest.entry !== 'string' && 'url' in manifest.entry.mcp) {
    const { host } = new URL(manifest.entry.mcp.url);
    if (!manifest.permissions.network?.includes(host)) {
      return bad(`"permissions.network" must list "${host}", because the tools are there.`);
    }
  }
  if (typeof manifest.entry === 'string') {
    // A link inside the package could still lead somewhere else.
    try {
      const [root, file] = await Promise.all([
        realpath(folder),
        realpath(join(folder, manifest.entry)),
      ]);
      if (!file.startsWith(root + sep)) return bad(`${manifest.entry} is outside the package.`);
    } catch {
      return bad(`${manifest.entry} does not exist.`);
    }
  }
  return { manifest, folder, bundled };
}

/** Reads every plugin in a folder laid out as `<type>/<name>/`. */
export async function readPackages(
  root: string,
  options: ReadOptions,
): Promise<(PluginPackage | BadPackage)[]> {
  const found: (PluginPackage | BadPackage)[] = [];
  for (const type of pluginTypes) {
    const entries = await readdir(join(root, type), { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory()) continue;
      const folder = join(root, type, entry.name);
      const item = await readPackage(folder, options);
      if ('manifest' in item && item.manifest.type !== type) {
        const problem = `It is a plugin of type "${item.manifest.type}" in the "${type}" folder.`;
        found.push({ folder, problems: [problem] });
      } else found.push(item);
    }
  }
  return found;
}

export function entryUrl({ manifest, folder }: PluginPackage): URL {
  return pathToFileURL(join(folder, manifest.entry as string));
}

/**
 * Puts plugins in the order they need each other. Ones that need each other in a circle can
 * never start, so they are kept apart, each with the reason.
 */
export function startOrder(packages: PluginPackage[]): {
  order: PluginPackage[];
  circles: Map<PluginPackage, string>;
} {
  const order: PluginPackage[] = [];
  const circles = new Map<PluginPackage, string>();
  const done = new Set<PluginPackage>();
  const path: PluginPackage[] = [];

  const visit = (item: PluginPackage) => {
    if (done.has(item)) return;
    const start = path.indexOf(item);
    if (start >= 0) {
      const names = path.slice(start).map(({ manifest }) => manifest.name);
      const reason =
        names.length === 1
          ? `${names[0]} needs another plugin of its own type to start first.`
          : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} each need the other to start first.`;
      for (const inCircle of path.slice(start)) circles.set(inCircle, reason);
      return;
    }
    path.push(item);
    // A tool starts only when it is first used, so nothing has to start before it.
    const { type: own, permissions } = item.manifest;
    for (const type of own === 'tools' ? [] : (permissions.use ?? [])) {
      packages.filter(({ manifest }) => manifest.type === type).forEach(visit);
    }
    path.pop();
    done.add(item);
    if (!circles.has(item)) order.push(item);
  };
  packages.forEach(visit);
  return { order, circles };
}
