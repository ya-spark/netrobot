# Plugin SDK

Everything you need to write a NetroBot plugin. The interfaces are still drafts, and can change until the first public release.

## Start from the example

Copy the [starter folder](starter), a small memory plugin in one file:

- `netrobot.plugin.json` says what the plugin is, and what it may do.
- `index.js` holds the code. It imports only `@netrobot/plugin-sdk`.
- `index.test.js` runs every check that a memory plugin must pass.

There is a [small example of each type](src/examples) too.

## Test your plugin

```js
import { pluginChecks } from '@netrobot/plugin-sdk/testing';
import { test } from 'node:test';
import plugin from './index.js';

for (const { name, run } of pluginChecks('memory', { plugin: () => plugin })) test(name, run);
```

The checks use a stand-in for the core that keeps everything in memory, so they need no AI, account or internet.

## Rules

- Pass only plain data: text, numbers, true or false, lists and simple objects. Your plugin may run in a process of its own.
- Keep data only in the store and folder the core gives you.
- Throw `PluginFailure` for a problem the user should read about. The details of any other error stay hidden, because they could hold a secret.
- Ask the core for another plugin with `core.use()`. Never import one.
- A plugin of type `tools` is a tool pack. Its owner puts it in a gateway to give its tools to agents. Tool packs are ordinary [MCP](https://modelcontextprotocol.io) servers, in any language.
