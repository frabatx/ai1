# Instagram CLI

The ultimate weapon against brainrot. The distraction-free, lightweight, portable Instagram client in your terminal.

<a href="https://trendshift.io/repositories/16231?utm_source=repository-badge&amp;utm_medium=badge&amp;utm_campaign=badge-repository-16231" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/repositories/16231" alt="supreme-gg-gg%2Finstagram-cli | Trendshift" width="250" height="55"/></a>

[![npm](https://img.shields.io/npm/v/@i7m/instagram-cli?style=flat-square)](https://www.npmjs.com/package/@i7m/instagram-cli)
[![downloads](https://img.shields.io/npm/dm/@i7m/instagram-cli?style=flat-square)](https://www.npmjs.com/package/@i7m/instagram-cli)
![PyPI](https://img.shields.io/pypi/v/instagram-cli)
[![PyPI Downloads](https://static.pepy.tech/badge/instagram-cli)](https://pepy.tech/projects/instagram-cli)

https://github.com/user-attachments/assets/ddcc5a2d-15da-4cd6-8747-9e7956b32c0b

> [!WARNING]
> This project is not affiliated with, authorized, or endorsed by Instagram. This is an independent and unofficial project. Using it might violate Meta's Terms of Service. Use at your own risk.

## Why Instagram CLI?

Empower yourself to become a 10x Instagrammer by minimizing distractions, enabling 100% keyboard control, and accessing it from any terminal — whether in your VSCode editor or your Linux server.

Instagram CLI allows you to use social media more intentionally -- to stay connected with people you care about rather than being exploited for your attention.

- Chat with your friends without falling into endless brainrot
- Stay updated with post and stories from people around you
- Focus on meaningful, intentional conversations and be productive
- Full keyboard navigation and shortcuts, no mouse, no touchscreens
- Celebrate the art and simplicity of **terminal UI (TUI)**

## Installation

### NPM

Requires Node.js v22 or higher.

```bash
npm install -g @i7m/instagram-cli
```

### Homebrew (macOS/Linux)

```bash
brew tap supreme-gg-gg/tap
brew install instagram-cli
```

The formula is available [here](https://github.com/supreme-gg-gg/homebrew-tap/blob/main/Formula/instagram-cli.rb).

For installation from source, please refer to the [TypeScript Client Documentation](./DEVELOPMENT.md).

## CLI Commands

The following commands will be available after installing the package:

```bash
instagram-cli                                  # display title art
instagram-cli --help                           # view available commands

# Authentication
instagram-cli auth login --username            # login with username and password
instagram-cli auth logout                      # logout and removes session
instagram-cli auth switch <username>           # switch to another saved account
instagram-cli auth whoami                      # display current default user

# Launches TUI interfaces
instagram-cli chat -u <username> -t <title>    # start chat interface
instagram-cli feed                             # view posts from people you follow
instagram-cli saved                            # view posts you have saved
instagram-cli stories                          # view stories from people you follow (BETA)
instagram-cli notify                           # view notifications (inbox, followers, mentions)

# Modify configuration
# See "Where files are stored" below for the config file location.
instagram-cli config                           # lists all config
instagram-cli config <key> <value>             # set config key to value
instagram-cli config edit                      # open config file in editor
```

#### Where files are stored

Instagram CLI follows the [XDG Base Directory spec](https://specifications.freedesktop.org/basedir-spec/latest/). Unset variables fall back to the defaults in brackets:

| What                                        | Location                                                      |
| ------------------------------------------- | ------------------------------------------------------------- |
| Config                                      | `$XDG_CONFIG_HOME/instagram-cli/config.ts.yaml` (`~/.config`) |
| Data (`advanced.dataDir`): sessions, media… | `$XDG_DATA_HOME/instagram-cli` (`~/.local/share`)             |
| Cache                                       | `$XDG_CACHE_HOME/instagram-cli` (`~/.cache`)                  |
| Logs                                        | `$XDG_STATE_HOME/instagram-cli/logs` (`~/.local/state`)       |

If `~/.instagram-cli/config.ts.yaml` exists, everything stays under `~/.instagram-cli` as in earlier versions. To switch to XDG locations, move the config file and your data (`users`, `media`, …) to the paths above, or log in again. Each `advanced.*Dir` key can also be set explicitly; relative paths resolve against `advanced.dataDir`.

If you want to use Instagram CLI with AI agents, see [one-turn commands](#one-turn-commands-for-ai-agents) that are non-interactive and designed for agents.

> [!TIP]
> You can easily manage multiple accounts with Instagram CLI!
> Your login for each account will be saved **locally** and you can switch between them using the `instagram-cli auth switch <username>` command or run a certain command with a specific account using the `--username` flag.

## Chat Commands

The bottom row of the screen always shows the keys that work at that moment, and everything can be done from the keyboard:

| Where     | Keys                                                                                                                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat list | `Enter` opens a chat, `/` searches chats, `@` searches people, `Tab` changes folder, `u` marks a chat as read or unread, `s` opens the settings, `r` refreshes, `Esc` or `q` quits (only `q` in the compact view)                                               |
| Writing   | `Enter` sends, `Tab` moves to the messages, `PageUp`/`PageDown` scroll, `Esc` goes back to the list                                                                                                                                                             |
| Messages  | `j`/`k` or `↓`/`↑` choose, `g`/`G` go to the first and the last one, `Enter` opens a photo, video or reel and plays or pauses a voice message, `r` replies, `a` reacts, `d` downloads, `:` writes a command about that message, `i` or `Esc` go back to writing |
| Listening | In the list and in any chat, also while writing: `Ctrl+P` pauses the voice message, `Ctrl+S` changes the speed, `Ctrl+B`/`Ctrl+F` go back and forward by 5 seconds, `Ctrl+X` closes it                                                                          |

A `?` next to a folder means it hasn't been loaded yet. What you don't send stays there as a draft until you close the app, and a message that could not be sent goes back to the composer.

Messages are marked as seen only while you are looking at them: the window is in front, the chat is open and its latest message is on screen. `u` does it from the list without opening the chat, and the sender can see it as well; pressed again it puts the chat back among those to read, and nobody is told.

If you are used to vim, turn on `chat.vimKeys`: in a chat `Esc` goes from writing to the messages, `j` and `k` move, `i` goes back to writing and `Esc` again goes back to the list.

When writing, the following commands are available:

```bash
# Select messages to perform actions
:select # same as Tab
:react <emoji | :emoji_name:>
:reply <text>
:unsend

# Media Handling
:view [number] # open a photo, video, reel or view-once media, or play a voice message (the number is next to it)
:upload <path-to-image-or-video>
:download [path-to-save] # of the selected message

# Navigation
:k # go up
:K # go to top
:j # go down
:J # go to bottom
```

> [!TIP]
> You can quickly include text files or images in a message by using `#` followed by the file path. For example, `#path/to/file.txt` or `#path/to/image.png`.
> Use `tab` and `enter` to autocomplete file paths. You can include emojis in messages with `:emoji_name:` e.g. `:thumbsup:` = 👍 (with fuzzy matching).

Instagram CLI supports mouse interactions as well, so you can click on messages to select them, scroll through the chat, and click to reposition the cursor when typing messages. We're gradually rolling out more mouse support in our TUI!

### Folders

The chat list shows one folder at a time: Primary, General or Requests. Press `Tab` or `1`, `2`, `3` to switch. Opening a request doesn't tell the sender you have read it, and nothing can be sent to them until you accept it with `:accept`.

### Photos, Videos, Reels and Voice Messages

Media opens full screen inside the terminal. Videos need [FFmpeg](https://ffmpeg.org) and a terminal that supports the Kitty graphics protocol, such as Ghostty or Kitty. While a video plays: `space` pauses, `←`/`→` skip 5 seconds, `m` toggles the sound, `o` opens it in the browser and `Esc` closes it.

Voice messages play inside the conversation, where their sound wave shows how much you have heard, and only need FFmpeg 4.4 or later. A row at the top of the screen stays there while you listen, also in the list and in the other chats, so you can write, move around and answer someone else. Its keys are next to it and need `Ctrl`, so they work while you write too; you can also click the wave to go to a point, the speed to change it and the rest of the row to pause. The speed, 1x, 1.5x or 2x, is kept for the next ones. When one ends, the one that the same person sent right after it starts on its own, also if you are in another chat; `chat.voiceAutoplay` turns this off. Opening a video pauses the voice message.

View-once media opens only after you confirm with `o`. The sender is told when you open it, as in the official app, and it can't be opened again. The app downloads all of it first: if it can't be shown, for example because it has expired or FFmpeg is missing, you find out why and the sender is not told. `Esc` stops it while it downloads. The app never saves it, but FFmpeg may keep a video that is playing in a temporary file without a name, which disappears with it.

To send a photo, copy it and paste it in the conversation with `Ctrl+V`, or with `Cmd+V` in Ghostty and Kitty on macOS. It appears above the message, still not sent: `Tab` chooses how long it can be seen, as in the official app (keep in chat, view once or allow replay), `Enter` sends it, with the text if there is one, and `Esc` removes it. Only one photo leaves at a time: a text with the path of another one waits. If Instagram does not confirm a photo, the app says that it may have been sent: check the chat, then `Enter` tries again with the same number, so that Instagram can tell it is the same photo. On Linux this needs `wl-paste` or `xclip`.

### Compact View

`instagram-cli config chat.compact true`, or the first of the settings below, shows each chat and each message on one row, without profile pictures and frames: about 20 chats in a window of 24 rows. In the list, `*` marks the chats with new messages and `m` the muted ones. Thumbnails take two rows and are hidden when the window is narrow.

### Settings

Type `:settings` or `/settings`, or press `s` in the chat list, to change the settings without leaving the app. They are saved right away. The same settings can be changed from the shell with `instagram-cli config <key> <value>`:

| Setting                     | Values                     | Default                              | What it does                                       |
| --------------------------- | -------------------------- | ------------------------------------ | -------------------------------------------------- |
| `chat.compact`              | `true`, `false`            | `false`                              | One row for each chat and message                  |
| `chat.previews`             | `off`, `small`, `large`    | `large`, `small` in the compact view | Size of the thumbnails in conversations            |
| `chat.reels`                | `true`, `false`            | `true`                               | Show the reels people send you                     |
| `chat.viewOnce`             | `true`, `false`            | `true`                               | Allow opening view-once media                      |
| `chat.sound`                | `true`, `false`            | `true`                               | Play videos with sound                             |
| `chat.voiceSpeed`           | `1`, `1.5`, `2`            | `1`                                  | How fast voice messages play                       |
| `chat.voiceAutoplay`        | `true`, `false`            | `true`                               | Go on with the voice message sent right after      |
| `chat.gifs`                 | `true`, `false`            | `false`                              | Show GIFs, which come from Giphy                   |
| `chat.vimKeys`              | `true`, `false`            | `false`                              | `Esc` goes from writing to the messages            |
| `notifications.desktop`     | `true`, `false`            | `false`                              | Notify new messages in chats you aren't looking at |
| `notifications.sound`       | `true`, `false`            | `false`                              | Play a sound with the notifications                |
| `advanced.backgroundLimit`  | a number, `0` for no limit | `20`                                 | Most requests the app sends on its own in an hour  |
| `advanced.strictConnection` | `true`, `false`            | `true`                               | Talk only to the servers of Instagram              |

### Requests to Instagram

New messages arrive through a single connection that stays open, so leaving the app open sends no requests. If the connection drops, the app says why and reconnects on its own, waiting longer after each failure, and in the meantime checks the open chat every 1 to 10 minutes. What could not be loaded because the network was down is tried again after 5 seconds, then less and less often; if the reason is another, the app says which and waits for you. Press `r` in the chat list to refresh it by hand.

These automatic checks stop at `advanced.backgroundLimit` requests per hour, while what you do yourself always goes through. If Instagram asks to slow down, everything stops for 15 minutes or as long as it says, then for twice as long each time it happens again, even if you close the app. `:settings` shows how many requests were sent.

None of this guarantees that Instagram will not flag your account.

### Who the App Talks To

Every connection, from the messages to the videos, must reach a server of Instagram whose certificate belongs to Meta and comes from a public authority. Anything else is refused before anything of yours is sent, including a company proxy or an antivirus that reads encrypted traffic with a certificate added to your computer. `:settings` lists the servers reached and who they belong to.

GIFs are the only thing that Instagram keeps elsewhere, on Giphy: they stay closed until you turn on `chat.gifs`. What you open in the browser with `o` follows the rules of the browser.

If you trust the proxy of your network and need it, run `instagram-cli config advanced.strictConnection false`. Certificates are still checked, but the ones added to your computer are accepted too. These checks protect the messages while they travel: they can do nothing about a program on your own computer that reads the screen or the memory. They need Node.js 22.19, 24.5 or later.

## One-turn Commands (for AI Agents)

These commands are non-interactive (no TUI) — they run once, print to stdout, and exit. They're designed for scripting, piping, and AI agent tool-use. All commands accept `-o json` for structured JSON output. Example usage includes:

```bash
# These are only example usages. Run -h / --help for full manual.
instagram-cli inbox
instagram-cli send <thread> --text "Hey, how are you?"
instagram-cli read <thread> --limit 10 --mark-seen --output json
instagram-cli read <thread> --message-id <id> --download "./photo.jpg"
instagram-cli reply <thread> --message-id <id> --text "Hey, how are you?"
instagram-cli unsend <thread> --message-id <id>
```

`<thread>` accepts a thread ID, username, or thread title. The title can be approximate only to read: to send, reply or unsend it must be exact, so that nothing ends up in another chat. There, one word is always taken as a username: for a group called with one word use its ID. Prefer passing thread IDs (from `inbox -o json`) directly to avoid redundant lookups.

> [!TIP]
> **Building an AI agent that uses Instagram?** Load [`./skills/instagram-skill/SKILL.md`](./skills/instagram-skill/SKILL.md)
> into your agent's workspace (or point your agent framework at it). It covers all commands, JSON
> output format, thread resolution, multi-account usage, and a recommended workflow.

```bash
npx skills add supreme-gg-gg/instagram-cli
```

## Displaying Images in TUI

When rendering images in the terminal, we automatically select the best image protocol based on your terminal emulator. If you experience issues with image rendering or wish to customize the image protocol, you can change the config setting with `instagram-cli config image.protocol <option>`. The available options are `"ascii", "halfBlock", "braille", "kitty", "iterm2", "sixel"`.

> [!NOTE]
> Make sure the configured protocol is supported by your terminal (e.g. `sixel` and `iterm2` protocols won't work in Kitty).

We use [Ink Picture](https://github.com/endernoke/ink-picture), our own open-source Ink `<Image>` component, for displaying images in the terminal. Any related issues or pull requests should be filed on the upstream repository.

## Contributing

We welcome contributors! Please see the comprehensive [CONTRIBUTING.md](CONTRIBUTING.md) file for details on how to get started, create issues, and submit pull requests. It is very important that you follow these instructions because we manage two different clients in the same repository. _Instagram CLI is NOT meant to be used for bot-behaviours, we will not accept contributions that add such features._

### Reporting Issues

Occasionally, Instagram may update their API or protocols which can cause certain features to break. If you encounter any issues, please report them on our [GitHub Issues page](https://github.com/supreme-gg-gg/instagram-cli/issues). Make sure to attach the relevant log files from the directory printed by `instagram-cli config advanced.logsDir` to help us diagnose and fix the problem quickly. You may want to redact sensitive data like your username for privacy.

### Sister projects

We contributed the following extensions to the [Ink](https://github.com/vadimdemedes/ink) open-source ecosystem for building Terminal UI apps:

- [Ink Picture, Ink-native image component](https://github.com/endernoke/ink-picture)
- [Wax, Ink routing framework](https://github.com/endernoke/wax).

## Star History

[![Star History Chart](https://star-history.dera.page/svg?repos=supreme-gg-gg/instagram-cli&type=date&legend=top-left)](https://star-history.dera.page/#supreme-gg-gg/instagram-cli&type=date&legend=top-left)
