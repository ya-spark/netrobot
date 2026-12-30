# Add your keys and accounts

You need one AI provider to start. Everything else is optional. Each guide below also opens in NetroBot, next to the box where the key goes:

- **AI providers:** when you first set up NetroBot, and later under **Plugins**, **AI providers**.
- **Google, GitHub and web search:** under **Gateways**. Open a gateway and tick the service.
- **n8n:** under **Gateways**, **Other gateways**.
- **Telegram, Slack and Discord:** under **Plugins**, **Channels**.

A key is like a password. NetroBot keeps it on your computer and never shows it again. Do not send it to anyone. If someone else has seen a key, delete it on the page where you made it, and make a new one.

The companies change their pages now and then, so a button can have a slightly different name.

## Claude

1. Open the [Claude Console](https://platform.claude.com/) and sign in, or make an account. This is not the same as a Claude chat plan.
2. Open [Billing](https://platform.claude.com/spending/billing), press **Buy credits** and choose an amount. Without credits, Claude does not answer.
3. Open [API keys](https://platform.claude.com/keys/api-keys) and press **Create key**. If it first offers other ways to connect, choose **Somewhere else**.
4. Name it NetroBot. Choose how long it lasts, and choose yourself as the linked account.
5. Copy the key. It starts with `sk-ant-` and is shown only once.
6. Paste it in NetroBot and save.

**If it does not work**

- "Credit balance is too low": buy credits in step 2.
- There is no **Create key** button: ask the person who manages your organization there.
- It worked and then stopped: the key may have reached its end date. Make a new one.

## OpenAI

1. Open the [OpenAI Platform](https://platform.openai.com/) and sign in, or make an account. A ChatGPT plan does not pay for this.
2. Open [Billing](https://platform.openai.com/settings/organization/billing/overview), add your payment details and buy credit. The smallest amount is $5. Turn off auto-reload if you do not want it to buy more by itself.
3. Open [API keys](https://platform.openai.com/api-keys) and press **Create new secret key**. Name it NetroBot, and leave its permissions on **All**.
4. Copy the key. It starts with `sk-` and is shown only once.
5. Paste it in NetroBot and save.

**If it does not work**

- It says you exceeded your quota: there is no credit left. Buy some in step 2. New credit can take a few minutes to count.
- Credit you do not use ends after a year.

## Gemini

1. Open the [API keys page of Google AI Studio](https://aistudio.google.com/apikey), sign in with your Google account and accept the terms.
2. If a key is already there, you can use it. Otherwise press **Create API key**.
3. Copy the key.
4. Paste it in NetroBot and save.

You can start free, with some models and a limit on how much you use. To use more, press **Set up billing** on the same page. Google's terms treat what you send on the free tier differently from the paid one, so read them before you use it for anything private.

**If it does not work**

- **Create API key** cannot be pressed: your work or school may not allow it. Use a personal Google account.
- It says you reached a limit: wait, choose another model, or set up billing.
- The key is marked **Blocked** or **Unrestricted**: make a new one.

## AWS Bedrock

1. Sign in to the [AWS console](https://console.aws.amazon.com/bedrock/home?region=us-east-1), or make an AWS account with a payment method.
2. At the top right, choose the region. NetroBot uses US East (N. Virginia), `us-east-1`, unless you change it under **Plugins**, **AI providers**, **AWS Bedrock**.
3. For Claude models, open the [Anthropic page](https://console.aws.amazon.com/bedrock/home?region=us-east-1#/providers/anthropic). If it shows **Submit use case details**, fill that in once. For the website, a page about you or your project is fine.
4. Open **Model catalog**, choose the model you want, open it in the playground and send one message. This turns the model on for your account.
5. Open [API keys](https://console.aws.amazon.com/bedrock/home?region=us-east-1#/api-keys), then the tab **Long-term API keys**, and press **Generate long-term API keys**.
6. Choose when it ends, and press **Generate**.
7. Copy the key, paste it in NetroBot and save.

AWS bills your account for what you use.

**With an access key instead:** if the computer that NetroBot runs on has `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in its environment variables, tick **Use the AWS keys from the environment variables**, and skip steps 5 to 7. It takes the region from `AWS_REGION`, and `AWS_SESSION_TOKEN` if there is one. NetroBot reads them each time and never saves them. Set them before NetroBot starts.

**If it does not work**

- "Access denied": the model is not turned on yet. Do steps 3 and 4 and wait up to 15 minutes.
- It worked and stopped the same day: that was a short-term key, which ends after 12 hours at most. Make a long-term one.
- A model is missing: it may not be offered in your region.

## Ollama

Ollama runs a model on your own computer. It is free, needs no key, and nothing leaves your computer.

1. Download [Ollama](https://ollama.com/download), install it and open it.
2. Open a terminal (on Windows, PowerShell) and run `ollama pull qwen3.5:4b`. This downloads about 4 GB, and the model needs about 8 GB of memory.
3. With 16 GB of memory, `ollama pull qwen3.5:9b` answers better.
4. Go back to NetroBot and use Ollama. Change the address only if Ollama runs somewhere else.

**If it does not work**

- NetroBot cannot reach it: open Ollama, and check that `ollama list` shows a model.
- It is slow: use the smaller model, and close other big programs.

## Google

Google lets a program on your own computer in only with a key made in your own Google account. It is free. You do this once, and the same key works for Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks and Contacts. Do it in a browser on the computer that runs NetroBot, because Google does not let you sign in from another one.

1. Open [Google's key page](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true) and sign in with the Google account you want to connect.
2. Choose a project, or make a new one. Any name is fine.
3. Keep **Desktop app** selected, accept the terms and press **Continue**.
4. Press **Download JSON**. Google shows the secret only this once.
5. In NetroBot, choose that file under **Key file**. Google's sign-in then opens by itself.
6. Choose the same account, and allow what it asks for.

For the next Google service, just press **Connect**. The key is already there.

**If it does not work**

- Google says it has not checked this app: the app is the key you just made. Choose **Advanced** or **Continue** to go on.
- "Access blocked" with a work or school account: the person who manages it has to allow this. Or use a personal account.
- You lost the file: open the key page again and make a new key.
- It asks you to sign in again every week: in the Google Cloud console, open **Google Auth Platform**, **Audience**, and press **Publish app**.

## GitHub

1. Open [GitHub's token page](https://github.com/settings/personal-access-tokens/new) and sign in.
2. Name it NetroBot, and choose when it ends.
3. Under **Resource owner**, choose yourself, or the organization that has the code.
4. Under **Repository access**, choose **Only select repositories** and pick the ones your agents may use.
5. Under **Permissions**, allow **Read and write** for **Contents**, **Issues** and **Pull requests**, and **Read-only** for **Actions**. Leave out what your agents do not need. For reading only, choose **Read-only** everywhere.
6. Press **Generate token** and copy it. It starts with `github_pat_` and is shown only once.
7. Paste it in NetroBot and save.

It is free. Your agents still ask you before they change anything.

**If it does not work**

- A repository is not found: it was not picked in step 4, or it belongs to someone else than the owner in step 3.
- An organization's repositories stay hidden: the organization may have to approve the token first. GitHub shows it as **pending** until then.
- "Resource not accessible": a permission from step 5 is missing. Open the token on GitHub and add it.

## Web search

NetroBot searches the web through Tavily. It gives 1,000 free credits each month, and a normal search uses one. It asks for no credit card.

1. Open [Tavily](https://app.tavily.com/home) and sign in, or make an account.
2. Your dashboard lists your API keys. Copy the one that is there, or press **+** to make one.
3. Paste it in NetroBot and save. It starts with `tvly-`.

**If it does not work**

- Searches stop near the end of the month: the free credits are used up. They come back next month.

## n8n

n8n is a program for building workflows, such as "when a form is filled in, add a row and send an email". NetroBot can find your workflows and run them. Your agent can use n8n and your other gateways in one task.

1. Open n8n and sign in as its owner or admin.
2. Open **Settings**, **Instance-level MCP**, and press **Enable MCP access**.
3. On the same page, under **Workflows enabled**, pick the workflows your agents may use. A workflow has to be published before it can run for real.
4. In NetroBot, open **Gateways**, **Other gateways**, **n8n**. Type the address you open n8n at, such as `http://localhost:5678` or `https://yourname.app.n8n.cloud`. Choose which agents can use it, and press **Add n8n**.
5. The new gateway **n8n** is now on the same page. Open it and press **Connect n8n**. n8n shows what **Netro** may do: read workflows, run them and see their results. Tick **I recognize and trust this URL** and press **Allow access**.
6. Ask your agent, such as "Run my workflow Add a customer for Ada". It asks you before it runs one, because a workflow can do anything.

**Only the tools of one workflow:** if you made a workflow with an **MCP Server Trigger**, give its production address instead, such as `http://localhost:5678/mcp/my-tools`. NetroBot does not know what those tools do, so it asks you each time, until you say what each one does under **MCP servers**.

**With an access token instead of signing in:** in n8n, press **Connect** on the same page and open the tab **API key**. Copy the token. In NetroBot, open the gateway **n8n** and type `Authorization=Bearer ` and then the token under **Account keys**.

**If it does not work**

- "Cannot be reached": check that n8n is running, and that its address opens in your browser on this computer. If NetroBot runs in Docker Desktop and n8n on the same computer, use `http://host.docker.internal:5678`, and a token instead of signing in.
- A workflow is not found or does not run: it was not picked in step 3, or it is not published.
- There is no **Instance-level MCP** in the settings: update n8n, or ask the person who manages it.

## Telegram

1. In Telegram, open [@BotFather](https://t.me/botfather) and send `/newbot`.
2. Give your bot a name, and then a username that ends in `bot`.
3. BotFather answers with a token, such as `123456:ABC...`. Copy it.
4. Paste it in NetroBot and save.
5. In Telegram, open your new bot, press **Start** and send it a message.
6. In NetroBot, under **Plugins**, **Channels**, your name appears. Press **This is me**. From then on it answers you.

It is free. Anyone can find your bot and write to it, but it answers only the people you let in.

**If it does not work**

- Your name does not appear: check the token, and send the bot another message. NetroBot has to be running.
- It does not answer in a group: it works in direct chats only.
- Someone else has the token: send `/revoke` to BotFather, and paste the new token here.

## Slack

1. In NetroBot, open the link **Where to get this** under **Bot token**. It opens Slack with everything NetroBot needs already chosen.
2. Choose your workspace, press **Next** and then **Create**.
3. Open **Install App**, press **Install to Workspace** and allow it. Copy the **Bot User OAuth Token**, which starts with `xoxb-`.
4. Open **Basic Information**, go to **App-Level Tokens** and press **Generate Token and Scopes**. Give it any name, add the scope `connections:write` and press **Generate**. Copy this token, which starts with `xapp-`.
5. Paste both tokens in NetroBot and save.
6. In Slack, find **NetroBot** under **Apps** and send it a message.
7. In NetroBot, under **Plugins**, **Channels**, your name appears. Press **This is me**.

**To use it in a Slack channel:** type `/invite @NetroBot` there, and then write a message that starts with `@NetroBot`. The channel appears in NetroBot under **Shared channels**. Choose who answers, and press **Answer here**.

**If it does not work**

- Slack does not let you install it: someone who manages the workspace has to approve it.
- Your name does not appear: check that both tokens are in the right boxes, and send another message. NetroBot has to be running.
- It is silent in a channel: it answers only messages that mention `@NetroBot`, and only after you pressed **Answer here**.

## Discord

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), make a new app and name it NetroBot.
2. Open **Bot**, press **Reset Token** and copy the token. It is shown only once.
3. Paste it in NetroBot and save.
4. Back on Discord's page, open **Installation**. Under **Install Link**, choose **Discord Provided Link**. Under **Default Install Settings**, for **Guild Install**, add the scope `bot` and the permissions **View Channels**, **Send Messages**, **Send Messages in Threads** and **Attach Files**. Save.
5. Copy the install link, open it in your browser and choose **Add to server**. A server of your own, with only you in it, is fine.
6. In Discord, click the bot in the list of members and send it a message.
7. In NetroBot, under **Plugins**, **Channels**, your name appears. Press **This is me**.

**To use it in a Discord channel:** write a message there that mentions the bot. The channel appears in NetroBot under **Shared channels**. Choose who answers, and press **Answer here**.

**If it does not work**

- You cannot add it to a server: you need the permission **Manage Server** there.
- You cannot send it a direct message: you and the bot must share a server, and that server must allow direct messages.
- It is silent in a channel: it answers only messages that mention it, and only after you pressed **Answer here**.
