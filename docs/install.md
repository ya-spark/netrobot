# Install NetroBot

Ready-made downloads appear on the [releases page](https://github.com/ya-spark/netrobot/releases) once the first version is released. Until then, run it from the code, as the [README](../README.md) says.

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

## Your phone on the same network

In **Settings**, turn on **Let other devices on my home network open NetroBot**, and open the address it shows. The connection is encrypted with a certificate your computer made itself, so the phone warns you once. It is off at first. You can also chat through [Telegram](https://telegram.org), which needs nothing open.

NetroBot collects no usage data. It contacts only the services you connect, and GitHub for updates.
