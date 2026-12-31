# Install NetroBot

There are no ready-made downloads yet, because the first version is not released. Until then, run NetroBot from the code, with or without Docker.

## Run without Docker

This works on Windows, Mac and Linux.

1. Install [Node.js](https://nodejs.org) 24 or later, and [Git](https://git-scm.com).
2. In a terminal (on Windows, PowerShell), run:

   ```
   git clone https://github.com/ya-spark/netrobot.git
   cd netrobot
   npm start
   ```

   The first start installs what it needs and builds NetroBot.

3. Open the address it shows, normally http://127.0.0.1:4310.
4. Sign in with the username `netro` and the password `netro`. You can change the password in **Settings**.

Leave the terminal open while you use NetroBot, and press Ctrl+C to stop it. To start it again, run `npm start` in the `netrobot` folder. To get newer code, stop NetroBot and run `git pull`, `npm ci` and `npm start`.

To use another port, run `npm start -- --port 5000`.

The next two sections work only once the first version is released.

## Windows and Mac

Download `NetroBot-Setup.exe` (Windows) or the `.dmg` (Mac) and open it. On a Mac, drag NetroBot to Applications. Open NetroBot, and it starts in your browser. A window stays open while it runs; closing it stops NetroBot.

The installers are not signed yet, so your computer warns you the first time. On Windows choose **More info**, then **Run anyway**. On a Mac, right-click NetroBot and choose **Open**.

## One command (Linux or Mac)

```
curl -fsSL https://raw.githubusercontent.com/ya-spark/netrobot/main/installer/install.sh | sh
```

## Docker

In a copy of this repository:

```
docker compose up -d
```

Then open http://localhost:4310. Your data is in the folder `netrobot-data` beside `compose.yaml`.

In Docker, NetroBot sees none of your other folders. To use one in a library, or let an agent work in it, add a line under `volumes` in `compose.yaml`, such as `- ~/Documents:/documents`, start it again, and choose `/documents`.

## Your data

The program and your data are apart. Your data is in the folder `.netrobot` in your home folder, and removing NetroBot keeps it. Delete that folder yourself only if you want everything gone.

To move to a new computer, stop NetroBot, copy the folder, and install NetroBot on the new one.

## Updates and backups

In **Settings**, NetroBot shows when a new version is out. It installs one only when you press the button, and backs everything up first. **Go back** returns to the version before, and keeps your data.

Backups are off until you turn them on there. A backup holds your chats, memory, files and settings, but not the key that opens your saved passwords, so you type those again on a new computer. From a terminal, `netrobot backup <folder>` makes one, and `netrobot restore <file>` puts one back while NetroBot is stopped.

## Agents that never stop

Agents work only while the computer is on and awake. For ones that never stop, install NetroBot on a small home server or a cloud machine, with the command or Docker above. Keep it closed to the internet, and reach it through a private connection such as SSH:

```
ssh -L 4310:127.0.0.1:4310 you@your-server
```

Then open http://localhost:4310 on your own computer. Do not open the port in the server's firewall.

## Behind your own website

You can put NetroBot on a public address, such as `https://example.com/netrobot`. Anyone who finds it can try your password, and whoever signs in can use your accounts and run code where NetroBot runs, so choose a long one.

1. Set `NETRO_PASSWORD` to a password of your own before the first start, and sign in as `netro`. Or change the password on the computer that runs NetroBot. The public address refuses the standard password, because everyone knows it.
2. Set `NETROBOT_PUBLIC_URL` to the address. Separate several with commas.
3. Run a proxy on the same computer that adds HTTPS, removes the path (`/netrobot`) and passes on the host name, as Caddy does. Send `/netrobot` to `/netrobot/`.

The recovery page stays on the computer that runs NetroBot.

## Your phone on the same network

In **Settings**, turn on **Let other devices on my home network open NetroBot**, and open the address it shows. The connection is encrypted with a certificate your computer made itself, so the phone warns you once. It is off at first. You can also chat through [Telegram](https://telegram.org), which needs nothing open.

NetroBot collects no usage data. It contacts only the services you connect, and GitHub for updates.
