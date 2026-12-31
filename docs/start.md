# Your first ten minutes

1. **Install NetroBot.** For now, [run it from the code](install.md).
2. **Sign in** with the username `netro` and the password `netro`, and choose your own. Keep the recovery code it shows. You can change the password later under **Settings**, **Password**.
3. **Choose an AI platform** from the list. Paste a key for Claude, OpenAI, Gemini or AWS Bedrock (Claude and Llama on your AWS account), or use a model on your computer through [Ollama](https://ollama.com). The AI company charges for what you use; a local model costs nothing. The [key guide](keys.md) shows each step. You can add other platforms later under **Plugins**, and set a monthly cost limit under **Settings**.
4. **Say hello to Netro Assistant**, your main assistant, called **Netro** on the screen. Ask it for what you need, such as "Create an agent for job applications". When it wants to change something, a card shows exactly what, and nothing happens until you press the button.

## Try the starter skills

Netro Assistant comes with six skills: **Daily news**, **Resume writer**, **Cover letter**, **Email writer**, **Summarizer** and **Day planner**. Just ask, such as "Fit my resume to this job" with the job description and your old resume. It uses only facts you gave it.

- **News every day:** open **Schedules**, choose "Daily news" and press **Resume**. For news on your own topics, open **External services** under **Gateways** and add a free [search key](keys.md) for **Web**.
- **Make them yours:** change, delete or add skills under **Skills**, below Netro in the menu. Only Netro has skills. Your other agents work from their own prompt.

## Good to know

- **Agents finish the job:** they plan, work step by step, check the result and go on until it is done or they need you. They stop to ask after 25 steps or about $1 of AI for one task. Press **Stop** at any time, and change the limits under **AI costs** in **Settings** and in the settings of LangGraph or Strands under **Plugins**.
- **Approvals:** sending and deleting wait for you. You can set rules on the **Permissions** screen.
- **Libraries:** documents your agents can search and read. Netro Assistant can use the default library. Open a library to look through it like a file explorer: drop files or folders in it, connect a folder on your computer, open a file beside the list, and search for the passages an agent would find. Its settings say which agents see it. An agent asks you before it saves or changes a file.
- **Files:** ask for a plan, a letter or a table as a file. It opens beside the chat, where you can copy it, download it or save it to a library. Each change is a new version.
- **What an agent can use:** press the button next to its name in the chat, and tick its gateways, libraries and memories. The page of an agent has the same, and its prompt.
- **Memories:** what your agents remember. Give each memory to the agents that need it on the **Memories** screen. Netro can use all of them, and has one of its own that no other agent sees.
- **Work in your folders:** in the same place, add a folder on your computer. The agent can then find, read and change files there, and it asks you before each change unless you choose otherwise. You can also let it ask to run commands. Nothing outside the folder is shown to it, but a command you allow runs as you and can reach more.
- **Long tasks:** when a task grows long, the agent writes down what it has done and goes on from there, so it does not lose its way or cost more and more.
- **Thinking:** press the line above an answer to see what the agent did and what its model shares of its thinking. For Ollama, turn this on under **Plugins**.
- **Activity:** everything that was done, and who allowed it.
- **Pause everything:** stops every agent at once.
- **Gateways:** the tools your agents can use, such as web search, Gmail, Google Calendar, Google Drive, GitHub or any MCP server ([how to connect them](keys.md)). Link one or more to each agent. **External services** is there from the start. When a service needs you to fill something in during a task, its question shows in the chat and under **Approvals**, and waits five minutes. You can also add your **n8n**, and let an agent use both.
- **Your own tools:** under **Gateways**, open a gateway and press **Add custom tool**. Write a tool in Python, test it beside the code and press **Deploy**. The agents with that gateway can use it at once, and other gateways can switch it on too. The code can do anything you can on this computer. `read_website` is there from the start, and gives an agent the content of a website as text. This needs Python 3.10 or newer on the computer NetroBot runs on.
- **Browser:** under Gateways, let an agent open websites and fill in forms. It uses Chrome or Edge on the computer NetroBot runs on, in a window you do not see, and it is not signed in anywhere. Once it has filled in something about you, nothing leaves that page until you have seen all of it and said yes. That includes what the page itself hides in the form. Buying something asks every time. Plain searches do not ask. An agent also opens addresses without asking, because it could not read the web otherwise, and an address can hold words from your chat. So do not tell an agent with the browser what no website may know. It cannot add files, or type passwords and card numbers. In Docker there is no browser, so it does not work there.
- **Plugins:** add tool packs with new tools, or chat from Telegram, Slack or Discord ([how to set them up](keys.md)). In a channel that others can read, an agent answers only once you allow it, and it uses no private memory there.
- **Netro Code:** an assistant for code that you can install beside NetroBot. Add **Netro Code** to a gateway under **Gateways**, and the agents with that gateway can give it a task in a project folder, such as "Fix the failing test in /home/me/app". What it wants to change or run waits for your yes here. Install it from [its repository](https://github.com/ya-spark/netro-code), and run `netro code` in a terminal once, to choose its AI model. Then **Code** in the menu lets you work with it here: open a project folder, ask for a change, look at it, and allow it or not.
- **Backups:** off until you turn them on in **Settings**.
