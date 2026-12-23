#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { startServer } from '@netrobot/server';

const help = `Usage: netrobot start [--port 4310] [--data <folder>]

  start    Start NetroBot on this computer
  --port   Use another port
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

if (values.help || positionals.length === 0) {
  console.log(help);
} else if (positionals[0] !== 'start' || positionals.length > 1) {
  fail(`Unknown command: ${positionals.join(' ')}\n\n${help}`);
} else {
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535)) {
    fail('The port must be a number from 0 to 65535.');
  }
  try {
    const { url, stop } = await startServer({
      ...(port !== undefined && { port }),
      ...(values.data !== undefined && { data: values.data }),
    });
    console.log(`NetroBot is running at ${url}`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => void stop().then(() => process.exit(0)));
    }
  } catch (error) {
    // These messages are written for the person who reads them.
    if ((error as Error).name === 'PluginFailure') fail((error as Error).message);
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    fail(`Port ${port ?? 4310} is already in use. Choose another one with --port.`);
  }
}
