# Queue

The work that is left for NetroBot, in order. Take the first queued item whose needs are done. Everything planned for the first version is built.

**Status** is one of: Queued, In progress, Done. Numbers with N belong to this list. The others are specs in the private planning repo.

## 1. Finish the first version

| Item                              | What it adds                                                                                      | Status |
| --------------------------------- | ------------------------------------------------------------------------------------------------- | ------ |
| N01 New names                     | The main assistant is called Netro Assistant, and Netroflow is shown as "under development"       | Done   |
| N02 Skills and settings from chat | Netro Assistant drafts and changes skills, and changes the settings of plugins, each with a click | Done   |
| N03 Plugin versions               | Shows the version of a plugin, and updates an added one in place                                  | Done   |
| N04 From Activity to the job      | An entry in Activity opens the chat it belongs to                                                 | Done   |
| N05 What came from Gmail          | Disconnecting can also delete what was saved from Gmail                                           | Done   |
| N06 Phone and keyboard            | Every screen works in a phone's browser, and with a keyboard only                                 | Done   |

## 2. Next

| Item                      | Needs                                                | Status |
| ------------------------- | ---------------------------------------------------- | ------ |
| 019 Agent task list       | The runtime in its own repo                          | Done   |
| 020 Live activity         | 019                                                  | Done   |
| 021 Workflows             | 020                                                  | Done   |
| 026 Events and conditions | 021                                                  | Done   |
| 029 Slack                 |                                                      | Done   |
| 030 Discord               |                                                      | Done   |
| 044 Browser control       |                                                      | Done   |
| N07 Coding tasks          | [Netro Code](https://github.com/ya-spark/netro-code) | Done   |
| N08 Code section          | N07                                                  | Done   |

## 3. Waiting for the owner

These need an account, a key, a setting or a choice.

- Nobody has tried the AI providers, Google, GitHub, web search, Telegram, Slack and Discord with real accounts yet. The owner decided on 29 December 2026 that this does not hold anything up. The steps to connect each are in [docs/keys.md](docs/keys.md). One thing to look at then: Google asks "are you sure?" before it sends an email, and NetroBot says yes if you have just allowed that very email.
- Turn on GitHub Pages, private vulnerability reports, secret scanning and Discussions in the settings of this repository.
- Decide about a first release, certificates for the installers, and who checks the security from outside.
- Try the installers on clean computers, and NetroBot from a phone on the same network.
