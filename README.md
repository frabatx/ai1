# AI1

**All in one: your chats in the terminal, one screen for every service.**

AI1 is made to stay open all day in a terminal window: compact, driven by the keyboard, without feeds, stories or anything else to scroll. Today it speaks Instagram; Telegram is next.

```
[1 All 3]   2 Requests ?                                                 1-3 of 3   Live
>*  Ada        Look at this view                                                   10:10
 *  Book club  Alan  I like it 📚                                                  10:12
 *  Alan       View once photo                                                     10:13


Enter open   Tab folder   / chats   @ people   u mark read   s settings           q quit
```

> [!WARNING]
> This is an independent and unofficial project, not affiliated with, authorized or endorsed by Instagram or Meta. Using it may go against their terms of service, and nothing here guarantees that they will not limit your account. Use it at your own risk.

## What it does

- Reads and writes messages, replies, reactions and emoji, with drafts for each chat
- Shows photos, videos and reels inside the terminal, and view-once media, telling the sender as the official app does
- Plays voice messages in the conversation while you write, move around or answer someone else
- Sends photos pasted from the clipboard: to keep, to view once or to replay
- Marks chats as read or unread, and as seen only what you are really looking at
- Keeps the requests to a minimum: none at all while it is open and nothing happens

It is a chat for people. Contributions for bots, mass messages or collecting data are not accepted.

## Try it without an account

The demo is the whole app with made-up chats. It connects to nothing.

```bash
git clone https://github.com/frabatx/ai1.git
cd ai1
npm ci
npm run demo
```

## Install

It needs Node.js 22.19 or later. [FFmpeg](https://ffmpeg.org) 4.4 or later is needed for videos and voice messages, and a terminal with the Kitty graphics protocol, such as Ghostty or Kitty, for videos and sharp photos. It is used every day on macOS; it should work on Linux too, where pasting photos needs `wl-paste` or `xclip`.

```bash
npm ci
npm run build
npm link                # makes the ai1 command

ai1 login instagram     # asks for username, password and, if needed, the code
ai1                     # opens your chats
```

| Command                    | What it does                                                             |
| -------------------------- | ------------------------------------------------------------------------ |
| `ai1`                      | Opens your chats                                                         |
| `ai1 login instagram`      | Logs in. `--sms` asks for the code with a text message                   |
| `ai1 logout instagram`     | Removes the session from this computer                                   |
| `ai1 config [key] [value]` | Shows or changes the settings; `default` as value goes back to the usual |

The password is asked for on the screen and never kept. It can't be given on the command line, because it would stay in the history of the shell.

## Keys

The bottom row always shows the keys that work at that moment.

| Where     | Keys                                                                                                                                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat list | `Enter` opens a chat, `/` searches chats, `@` searches people, `Tab` or a number changes folder, `u` marks as read or unread, `s` opens the settings, `r` refreshes, `q` quits                                        |
| Writing   | `Enter` sends, `Tab` goes to the messages, `Ctrl+V` pastes a photo, `:` starts a command, `Esc` goes back to the list                                                                                                 |
| Messages  | `j`/`k` or the arrows move, `g`/`G` go to the first and the last one, `Enter` opens or plays, `r` replies, `a` reacts, `d` downloads, `:` writes a command about that message, `i`, `Tab` or `Esc` go back to writing |
| Listening | Everywhere, also while writing: `Ctrl+P` pauses, `Ctrl+S` changes the speed, `Ctrl+B`/`Ctrl+F` go back and forward by 5 seconds, `Ctrl+X` closes                                                                      |
| Video     | `space` pauses, the arrows skip 5 seconds, `m` turns the sound on or off, `o` opens it in the browser, `Esc` closes                                                                                                   |

For who is used to vim, `chat.vimKeys` makes `Esc` go from writing to the messages, and `i` back. The mouse works too: click a chat, a message or a point of the text, and scroll.

While writing:

| Command                    | What it does                                                                     |
| -------------------------- | -------------------------------------------------------------------------------- |
| `:reply`, `:react [😀]`    | Answers or reacts to the selected message; `:react :heart:` works too            |
| `:unsend`                  | Takes back the selected message                                                  |
| `:view [number]`           | Opens a photo, video or reel, or plays a voice message: the number is next to it |
| `:download [path]`         | Saves the selected media; a file that is already there is left as it is          |
| `:upload <path>`           | Sends a photo, or an MP4 or MOV video                                            |
| `:accept`                  | Accepts a request, which can't be answered before                                |
| `:settings`                | Changes the settings without leaving the app                                     |
| `#path/to/photo` in a text | Sends that photo, and then the text                                              |

## Settings

Press `s` in the list, or use `ai1 config <key> <value>`:

| Setting                                                        | Values                                                      | Default      | What it does                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------- | ------------ | -------------------------------------------------- |
| `chat.previews`                                                | `off`, `small`, `large`                                     | `small`      | Size of the thumbnails in conversations            |
| `chat.reels`                                                   | `true`, `false`                                             | `true`       | Show the reels people send you                     |
| `chat.viewOnce`                                                | `true`, `false`                                             | `true`       | Allow opening view-once media                      |
| `chat.sound`                                                   | `true`, `false`                                             | `true`       | Play videos with sound                             |
| `chat.voiceSpeed`                                              | `1`, `1.5`, `2`                                             | `1`          | How fast voice messages play                       |
| `chat.voiceAutoplay`                                           | `true`, `false`                                             | `true`       | Go on with the voice message sent right after      |
| `chat.vimKeys`                                                 | `true`, `false`                                             | `false`      | `Esc` goes from writing to the messages            |
| `notifications.desktop`                                        | `true`, `false`                                             | `false`      | Notify new messages in chats you aren't looking at |
| `notifications.sound`                                          | `true`, `false`                                             | `false`      | Play a sound with the notifications                |
| `instagram.gifs`                                               | `true`, `false`                                             | `false`      | Show GIFs, which are kept by Giphy                 |
| `instagram.backgroundLimit`                                    | a number, `0` for no limit                                  | `20`         | Most requests the app makes on its own in an hour  |
| `instagram.strictConnection`                                   | `true`, `false`                                             | `true`       | Talk only to the servers of Instagram              |
| `image.protocol`                                               | `kitty`, `iterm2`, `sixel`, `halfBlock`, `braille`, `ascii` | the best one | How the terminal draws pictures                    |
| `advanced.dataDir`, `advanced.downloadDir`, `advanced.logsDir` | a folder                                                    | see below    | Where the app keeps its files                      |

## Privacy

What the app does with your messages is in [docs/privacy.md](docs/privacy.md). In short:

- Messages, photos, videos and voice messages stay in memory and are never written to the disk, unless you download them.
- What keeps you logged in is encrypted, and its key is in the Keychain of macOS.
- Every connection must reach a server of the service whose certificate really belongs to it: a proxy that reads the traffic is refused before anything of yours is sent.
- There is no telemetry, and no server of this project: the app talks only to the services you log in to.

| What                                         | Where                       |
| -------------------------------------------- | --------------------------- |
| Settings                                     | `~/.config/ai1/config.yaml` |
| Encrypted sessions, and downloads            | `~/.local/share/ai1`        |
| Logs, without messages, deleted in two weeks | `~/.local/state/ai1/logs`   |

`XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` are respected.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how the project is made and how to work on it; [docs/connectors.md](docs/connectors.md) how to add a service.

## Credits

AI1 started from [instagram-cli](https://github.com/supreme-gg-gg/instagram-cli) by Jet Chiang and James Zheng: the access to Instagram and a part of the screen come from there. If you want feeds, stories, or commands for scripts, that is the project to look at.

It stands on [Ink](https://github.com/vadimdemedes/ink), [Ink Picture](https://github.com/endernoke/ink-picture), [instagram-private-api](https://github.com/dilame/instagram-private-api), [instagram_mqtt](https://github.com/Nerixyz/instagram_mqtt) and, for the login, on what [instagrapi](https://github.com/subzeroid/instagrapi) found out.

[MIT](LICENSE)
