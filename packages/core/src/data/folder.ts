import { chmod, mkdir, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Everything that belongs to the user, in one place outside the program's own folder. */
export interface DataFolder {
  /** Of the product, such as "netrobot". */
  name: string;
  root: string;
  database: string;
  /** The main key. Never put in a backup beside the data it opens. */
  key: string;
  files: string;
  /** Documents added to libraries, in one folder for each. */
  libraries: string;
  plugins: string;
  pluginData: string;
  skills: string;
  backups: string;
  logs: string;
}

/** Where a product keeps its data. Its name is on the database, the logs and the backups. */
export function productFolder(name: string, root: string) {
  const at = (name: string) => join(resolve(root), name);
  return {
    name,
    root: resolve(root),
    database: at(`${name}.db`),
    key: at('key'),
    files: at('files'),
    libraries: at('libraries'),
    plugins: at('plugins'),
    pluginData: at('plugin-data'),
    skills: at('skills'),
    backups: at('backups'),
    logs: at('logs'),
  } satisfies DataFolder;
}

/**
 * Makes what is missing, for only this account on the computer to open. Windows ignores these
 * modes, and there the user's home folder is already closed to other accounts.
 */
export async function prepareFolder(folder: DataFolder): Promise<void> {
  await mkdir(folder.root, { recursive: true, mode: 0o700 });
  const { files, libraries, plugins, pluginData, skills, backups, logs } = folder;
  for (const path of [files, libraries, plugins, pluginData, skills, backups, logs]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
  // SQLite gives the files it adds beside the database the same mode.
  await (await open(folder.database, 'a', 0o600)).close();
  await chmod(folder.database, 0o600);
}
