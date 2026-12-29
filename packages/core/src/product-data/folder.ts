import { homedir } from 'node:os';
import { join } from 'node:path';
import { type DataFolder, productFolder } from '../data/folder.js';

/** Where NetroBot keeps what belongs to the user. `NETROBOT_DATA` chooses another place. */
export function dataFolder(
  root = process.env.NETROBOT_DATA || join(homedir(), '.netrobot'),
): DataFolder {
  return productFolder('netrobot', root);
}
