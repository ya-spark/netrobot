# NetroBot

An open source AI assistant that runs on your own computer. Create agents, connect your tools, and let them handle everyday work such as email. Sending and deleting wait for your approval. You can set rules that allow more, but deleting something for good and paying always ask.

Everything for the first version is built, but there is no release yet. You chat with **Netro Assistant**, which can set up agents of your own. Use your own AI key, or a model on your computer through [Ollama](https://ollama.com). What comes next is in the [queue](QUEUE.md).

## Try it

You need [Node.js](https://nodejs.org) 24 or later. In a copy of this repository, run:

```
npm start
```

This installs what it needs, builds NetroBot and shows the address to open. Sign in with the password `netrobot` and choose your own. Then add a key for Claude, OpenAI, Gemini or AWS Bedrock, or use a model on your computer through Ollama. Only your own computer can reach NetroBot.

Forgot your password? Run `npm start -- reset-password`. Nothing is lost. To use another port, run `npm start -- --port 5000`.

Everything that belongs to you is kept in the folder `.netrobot` in your home folder. To use another one, add `--data <folder>`. The file `key` in it opens your saved passwords, so never share it or keep it with a backup.

On Linux, `scripts/run.sh`, `scripts/stop.sh` and `scripts/restart.sh` run NetroBot in the background.

Ready-made installers, Docker and other ways to run it are in the [install guide](docs/install.md).

## If it stops working

A plugin that fails gives way to the last one that worked. If that is not enough, make a recovery code with `npm start -- recovery-code`, keep it somewhere safe, and open `/recovery` on the address NetroBot shows. It opens only on the computer that runs NetroBot, and can bring back the plugins it came with. `npm start -- restore-originals` does the same without the page.

## What it does

- Chat with agents you create from templates
- Work on a task until it is done, and stop to ask when it needs you or reaches your limits
- Sort your inbox and draft replies in Gmail
- Group tools in gateways, add any MCP server, and choose which agents can use them
- Ask who you are and how it should be in a short first chat, kept on a Profile page you can edit
- Remember what matters, and let you see, edit and delete it
- Run on a schedule, when an email comes in, or when another program says so
- Follow workflows, whose steps are the same every time
- Work with Claude, OpenAI, Gemini, Claude and Llama on AWS, or a local model, and show what each agent costs
- Run agents on LangGraph or Strands, two open source agent frameworks
- Open websites and fill in forms, which are sent only after your OK
- Search the web, chat on Telegram, Slack and Discord and learn new skills

## Develop

```
apps/        the server, web app and command-line tool
packages/    code the apps share
plugins/     one folder per type, then one per plugin
vendor/      the packages of the Netro runtime, which runs the agents
```

The Netro runtime has jobs, permissions, chats, memory, costs and most plugins. Other Netro products use it too, so it is made in a repository of its own, which is not public yet. If something in it should change, open an issue here. For those with access, `node scripts/update-runtime.mjs <its folder>` brings a change here.

To write a plugin, start with the plugin SDK. Its guide is in `node_modules/@netro-runtime/plugin-sdk/README.md` after `npm ci`.

`npm run check` builds everything and runs the type, lint and test checks that every pull request must pass. Plugins never import each other, and a lint rule enforces it.

## Help and contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and report security problems privately as [SECURITY.md](SECURITY.md) says.

## Licence

NetroBot is under the [MIT licence](LICENSE).
