# Contributing

Thank you for helping. Contributions are under the [MIT licence](LICENSE), the same as NetroBot.

## Set up

You need [Node.js](https://nodejs.org) 24 or later and Git.

```
git clone https://github.com/ya-spark/netrobot.git
cd netrobot
npm ci
npm run check
npm start
```

`npm run check` builds everything and runs the type, lint and test checks. Every pull request must pass it on Linux, Windows and Mac.

## Send a change

1. Fork the repository and make a branch.
2. Make one change at a time, with a test that fails without it.
3. Run `npm run check`, and `npm run format` if it asks.
4. Open a pull request that says what changes for the user.

Plugins never import each other; they use what the core gives them. To write one, start with the plugin SDK. Its guide is in `node_modules/@netro-runtime/plugin-sdk/README.md` after `npm ci`. The code that runs agents is in the Netro runtime, so that other products can share it. Its repository is not public yet, so open an issue here if something in it should change. Never put a password or key in the code, a test or an issue.

## Share an agent

Add a folder under [community/agents](community/README.md). No code is needed.

## Questions and ideas

Ask in [Discussions](https://github.com/ya-spark/netrobot/discussions). Report bugs and suggest ideas with the [issue forms](https://github.com/ya-spark/netrobot/issues/new/choose). For security problems, see [SECURITY.md](SECURITY.md).
