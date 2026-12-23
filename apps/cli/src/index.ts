#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { newRecoveryCode, resetPassword, restoreOriginals, startServer } from '@netrobot/server';
import { askPassword } from './password.js';

const help = `Usage: netrobot <command> [--data <folder>]

  start              Start NetroBot on this computer. Add --port to use another port than 4310
  reset-password     Set a new password if you forgot yours
  recovery-code      Make a new code for the recovery page. The one before stops working
  restore-originals  Use only the plugins that came with NetroBot, from the next start

  --data   Keep your data in another folder than .netrobot in your home folder
`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        port: { type: 'string' },
        data: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    return fail(`${(error as Error).message}\n\n${help}`);
  }
}

const { positionals, values } = readArgs();

const [command, ...more] = positionals;
const data = values.data === undefined ? {} : { data: values.data };

async function start() {
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535)) {
    fail('The port must be a number from 0 to 65535.');
  }
  try {
    const { url, stop } = await startServer({ ...(port !== undefined && { port }), ...data });
    console.log(`NetroBot is running at ${url}`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => void stop().then(() => process.exit(0)));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    fail(`Port ${port ?? 4310} is already in use. Choose another one with --port.`);
  }
}

const commands: Record<string, () => Promise<void>> = {
  start,
  'reset-password': async () => {
    const password = await askPassword('New password: ');
    if ((await askPassword('The same again: ')) !== password) fail('The two were not the same.');
    await resetPassword(password, data);
    console.log('The password is changed, and every browser is signed out.');
  },
  'recovery-code': async () => {
    console.log(`Your new recovery code is ${await newRecoveryCode(data)}

Keep it somewhere safe, and not on this computer. It is not shown again.`);
  },
  'restore-originals': async () => {
    await restoreOriginals(data);
    console.log(
      'NetroBot will use only the plugins it came with. If it is running, stop it and start it again.',
    );
  },
};

if (values.help || command === undefined) {
  console.log(help);
} else if (!Object.hasOwn(commands, command) || more.length > 0) {
  fail(`Unknown command: ${positionals.join(' ')}\n\n${help}`);
} else {
  try {
    await commands[command]!();
  } catch (error) {
    // These messages are written for the person who reads them.
    if ((error as Error).name === 'PluginFailure') fail((error as Error).message);
    throw error;
  }
}
