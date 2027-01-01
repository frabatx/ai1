# Guide

[Install](#install) · [Logging in](#logging-in) · [Commands of the shell](#commands-of-the-shell) · [Keys](#keys) · [Settings](#settings) · [Where the files are](#where-the-files-are)

## Install

You need:

- **[Node.js](https://nodejs.org)** 22 or 24, up to date: at least 22.20 or 24.12;
- **[FFmpeg](https://ffmpeg.org)** 4.4 or later, for videos, voice messages and WebP stickers (`brew install ffmpeg`);
- **a terminal with the Kitty graphics protocol**, such as [Ghostty](https://ghostty.org) or [Kitty](https://sw.kovidgoyal.net/kitty/), for videos and sharp photos. In the others photos are drawn as well as they can, and videos don't play.

On Linux, use FFmpeg with PulseAudio output and a PulseAudio server or PipeWire's PulseAudio compatibility service. On Wayland, install `wl-clipboard` for `wl-copy` and `wl-paste`. On X11, install `xclip` for both copying text and pasting photos. The following commands work on macOS and Linux.

```bash
git clone https://github.com/frabatx/ai1.git
cd ai1
npm ci
npm run build
npm link                # makes the ai1 command

ai1 login instagram     # or telegram, or whatsapp: only those you use
ai1                     # opens your chats
```

To update: `git pull`, `npm ci` and `npm run build`. To remove it: `ai1 logout` for each service, then `npm unlink -g ai1`. If you also want to delete the folders [below](#where-the-files-are), first move elsewhere the photos and videos you downloaded: they are in there too.

### Windows Terminal

Native Windows support is experimental. Use PowerShell from the project directory with Git and Node.js 22.20+ or 24.12+ installed. For playback, put both `ffmpeg.exe` and `ffplay.exe` from a recent FFmpeg distribution on `PATH`. Use a local NTFS directory for the data and session key. Keep it private to your Windows account.

```powershell
npm.cmd ci
npm.cmd run demo
# Quit the demo with q before continuing.
npm.cmd run build
node .\dist\cli.js --help
node .\dist\cli.js login whatsapp
node .\dist\cli.js
```

For a global command, run `npm.cmd link` and use `ai1.cmd`. These commands work without changing PowerShell's execution policy. If the terminal takes `Ctrl+V`, use `:upload "C:\Photos\my photo.jpg"` or drop the file. A terminal without Kitty graphics still supports text, voice playback and photo previews. Video playback inside the terminal needs Kitty graphics.

## Logging in

- **Instagram** asks for username, password and, if needed, the code. The password is asked for on the screen and never kept. It can't be given on the command line, because it would stay in the history of the shell.
- **Telegram** wants to know which app is connecting, so the first time you need two codes, free and only yours: [here is where to find them](telegram.md#logging-in). Then you frame a QR code with the phone.
- **WhatsApp** shows a QR code to frame with the phone, in Settings, Linked devices. It allows only its own apps and can block your number, for some time or for good: the command reminds you, and goes on only if you write `yes`.

With more than one service, the first list has the chats of all of them. If one can't be opened the others work as usual, and the app says why.

## Commands of the shell

| Command                     | What it does                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `ai1`                       | Opens your chats                                                                        |
| `ai1 login <service>`       | Logs in to `instagram`, `telegram` or `whatsapp`                                        |
| `ai1 login instagram --sms` | Asks for the code with a text message                                                   |
| `ai1 login telegram --new`  | Logs in again, or with another account                                                  |
| `ai1 logout <service>`      | Removes what keeps you logged in from this computer. Telegram and WhatsApp are told too |
| `ai1 config [key] [value]`  | Shows or changes the settings; `default` as value goes back to the usual                |

## Keys

Press **`h`** in the chat list or while selecting messages. While writing, type **`:help`** and press `Enter`. The table shows what each key does in each part of the app, including the current Vim setting.

Use `Tab` or `Shift+Tab` to jump between sections, `j` or `k` to scroll, and `PgUp` or `PgDn` for a page. `g` and `G` go to the top and bottom. Close the guide with `Esc`, `h` or `q` to return to the same selection. The bottom row of each screen also suggests the keys that fit.

| Where     | Keys                                                                                                                                                                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat list | `Enter` opens a chat, `/` searches chats, `@` searches people, `Tab` or a number changes folder (with more services, a number changes service and `Tab` its folder), `u` marks as read or unread, `s` opens the settings, `r` refreshes, `q` quits |
| Writing   | `Enter` sends, `Tab` goes to the messages, `Ctrl+V` attaches the photos and videos you copied, `Tab` then chooses how long they stay, `Backspace` takes away the last one, `:` starts a command, `Esc` goes back to the list                       |
| Messages  | `j`/`k` or the arrows move, `g`/`G` go to the first and the last one, `Enter` opens or plays, `r` replies, `a` reacts, `d` downloads, `:` writes a command about that message, `i`, `Tab` or `Esc` go back to writing                              |
| Listening | In the list and in every chat, also while writing: `Ctrl+P` pauses, `Ctrl+S` changes the speed, `Ctrl+B`/`Ctrl+F` go back and forward by 5 seconds, `Ctrl+X` closes                                                                                |
| Video     | `space` pauses, the arrows skip 5 seconds, `m` turns the sound on or off, `o` opens it in the browser if it can, `Esc` closes. One to view once can only be paused, muted or closed                                                                |

For who is used to vim, `chat.vimKeys` makes `Esc` go from writing to the messages, and `i` back. The mouse works too: click a chat, a message or a point of the text, and scroll.

### When someone is typing

When a service reports that someone is typing, `typing...` appears in the chat list and next to the open chat's name. In groups you can see a name or the number of people typing. The preview returns when the person stops, their message arrives, the connection drops or six seconds pass without an update. Some chats send no such signal.

For WhatsApp, open the chat to request typing updates. AI1 asks again after a reconnect. In the list you see the updates WhatsApp delivers, which may omit chats you haven't opened.

When you edit a WhatsApp message, `You are typing...` means AI1 sent your typing status. The other person's app decides whether to show it. The indicator clears when you send, leave the composer or stop editing for four seconds. Turn off **Share typing** in settings to keep your typing private. You can still see other people's indicators. Instagram and Telegram only receive typing updates.

### Copy lines

Press `Tab` to move to the messages. Choose one and press `y` to copy its entire text to the system clipboard. To copy a range, press `v`. The selection starts at the first line of the message.

- Use `j`/`k` or the arrows to extend or shrink the selection, even across messages. `g` and `G` go to the first and last loaded lines.
- Press `o` to move the other end. To copy just the second line of a message, press `v`, `j`, `o`, `j`, `y`.
- Press `y` to copy, or `Esc` or `v` to cancel. Both return to the messages. Press `i` to resume writing.

The copy keeps line breaks, blank lines, links, captions and emoji in reading order. A long line wrapped by the terminal still counts as one line. Names, times, quoted replies, reactions and media are left out. A selection skips messages without text. `Enter` still opens media outside visual mode.

### Emoji in messages

Type `<3` for ❤️, `</3` for 💔, `:)` for 🙂, `;)` for 😉, `:D` for 😄 or `:*` for 😘. Use them on their own or after a space. The preview updates as you type, so `<30` stays a number. Press `Enter` to send the emoji. AI1 also displays these shortcuts as emoji in older messages. Copying an older message keeps its original spelling.

Type `:smi` and choose with ↑ or ↓. `Tab` or `Enter` inserts the emoji. Press `Enter` again to send, or `Esc` to close the suggestions before choosing. You can also type a complete name like `:heart:`, `:smile:` or `:+1:`, even as the first word. Only known names between colons expand. Commands like `:reply` keep priority while their names match.

If your terminal shows empty boxes, choose **Emoji → names** in settings or run `ai1 config chat.emoji names`. You will see names like `:heart:` in the conversation. Your contacts receive the actual emoji and copying keeps it too. Use `ai1 config chat.emoji symbols` to see the symbols again.

### Mention someone

Type `@` in the message box, then part of a name or username. Use ↑ and ↓ to choose and `Tab` or `Enter` to insert the mention. The selected name appears in cyan. Press `Enter` again to send. `Esc` closes the suggestions. Editing inside a selected name removes its link to that person.

Suggestions come from people already known in this chat. In Telegram groups, these are the authors of loaded messages. WhatsApp and Telegram send the selected person's identifier. Instagram sends their `@username` in the text. A separate notification depends on Instagram.

### Choose the size of photos

Paste or drop photos, then press `Ctrl+G` to switch all photos in this draft between **Standard** (up to 2,048 pixels on the longer side) and **Full resolution** (all the pixels in the image you gave AI1). The preview shows the size before sending. `Tab` still controls how long the photos stay. A new draft starts in Standard.

Both choices make a fresh JPEG without camera metadata. Full resolution can take longer and use more data. Telegram gets full-size photos as JPEG files when they stay in the chat. Disappearing photos keep their usual protection. WhatsApp and Instagram receive photos. Services can still resize or compress them.

### Video calls

**Incoming WhatsApp and Telegram calls.** While AI1 is connected, a banner appears in the inbox or chat. Press `Ctrl+Y` to see who is calling and choose an action. Your draft stays in the chat.

| Key   | Action                                                               |
| ----- | -------------------------------------------------------------------- |
| `a`   | Answer with the microphone only                                      |
| `v`   | Answer with the camera and microphone, available on video calls      |
| `d`   | Decline the call, including on your other devices                    |
| `Esc` | Before answering, dismiss the banner locally. During a call, hang up |
| `m`   | Mute or unmute after connecting                                      |

**Starting a call.** Open a conversation, type `:videocall` and press Enter. Check the service and name at the top. Press `Esc` to cancel.

- In a one-to-one **WhatsApp or Telegram** chat, press `c` to enable the camera and microphone and call that person. Use headphones to avoid echo. Once connected, `m` switches the microphone off or on. The camera stays on. Press `Esc` or `q` to hang up.
- For **Instagram**, press `o` to open Direct or `b` to see the video here. With `b`, a local preview page opens in your browser. Use **Open Direct** if you need to open the conversation. Check the account and recipient, then start or answer the call in Instagram if your browser and account support calls. Return to the preview page, click **Choose a tab or window**, select just the call, check the picture and click **Show in ai1**. The entire selected surface can appear in the terminal, including messages after the call. Press `Esc` to stop the preview. Use Instagram to mute or hang up.
- In `npm run demo`, use the same command and `c` to see a generated picture. No call leaves the computer and no devices are opened.

Native calls are experimental and limited to one conversation with one person at a time. There is no recording or automatic redial. The banner expires after at most 45 seconds. Native setup stops after one minute. A Kitty graphics terminal gives a sharper picture. Other terminals show coloured text blocks.

The Instagram preview needs a local desktop browser that supports sharing a tab or window and identifies its type. It rejects whole screens. Choose the surface within three minutes. A background tab or minimized window can slow down or freeze the picture. Instagram ringing and call controls stay in the browser.

Use a local terminal and allow camera and microphone access on the computer running AI1. WhatsApp needs FFmpeg with libx264 and AVFoundation on macOS, V4L2 and PulseAudio on Linux, or DirectShow and FFplay on Windows. It uses the default devices, the first DirectShow devices on Windows and `/dev/video0` on Linux. Telegram uses the first camera, microphone and speaker reported by NTgCalls. The native modules in this version support Apple silicon, Windows x64 and Linux x64 or arm64. Device availability and real calls still need testing on each platform.

### Commands while writing

| Command                        | What it does                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `:reply <text>`, `:react [😀]` | Answers or reacts to the selected message; `:react :heart:` works too                                  |
| `:unsend`                      | Takes back the selected message                                                                        |
| `Ctrl+Y`                       | Opens the options for an incoming call without changing your draft                                     |
| `:videocall`                   | Shows the name and asks before calling or opening a browser                                            |
| `:view [number]`               | Opens a photo, sticker, video or reel, or plays a voice message by number                              |
| `:download [path]`             | Saves the selected photo, sticker, video or file. Skips view-once media and never overwrites a file.   |
| `:upload [--full] <path>`      | Sends one or more photos or MP4 or MOV videos. Use `:upload --full "my photo.jpg"` for full resolution |
| `:accept`                      | Accepts a request, which can't be answered before                                                      |
| `:help`                        | Opens the keyboard shortcuts and commands without sending a message                                    |
| `:settings`                    | Changes the settings without leaving the app                                                           |
| `:check`                       | Reloads recent messages in this chat. On WhatsApp it asks the phone even if the page looks complete    |
| `#path/to/photo` in a text     | Sends that photo or video, as many as you want, and then the text                                      |

What could not be sent comes back to where you wrote it, to be sent again or changed. If you are writing something else it waits, and `Enter` with nothing written brings it back. When the app says that something may have been sent, look at the chat first: if it is there, `Esc` takes away its photos and `Ctrl+C` its text.

### If messages seem to be missing

In the chat list, press `r` to retry the connection and reload the list. `Sync delayed` means the live connection is open but the list or messages still need attention. You can keep using the chats that loaded.

While WhatsApp is connected, AI1 checks up to three recently visited chats, starting with the open one. It schedules at most one chat per minute. A chat becomes eligible five minutes after the last request for its latest page. A closed chat drops out after 30 minutes. Background checks never mark a closed chat as read.

`Live` describes the connection. When space permits, `Checked 14:32` shows when the phone last answered a history check successfully. Keep the phone connected and type `:check` in the chat, then press Enter, to check immediately. The command sends no chat text. While a check is pending or incomplete, AI1 keeps the messages and pauses automatic read receipts. The header shows `Sync delayed` and the shortcuts stay visible below.

When you reply at the bottom of a synced WhatsApp chat, AI1 can finish marking the messages you saw as read even if you immediately press `Esc`. If the chat shows `Sync delayed`, keep it open. AI1 lets the check finish or retries an incomplete check once after a successful send. The `*` stays if there may still be messages you haven't seen.

AI1 asks for history before the latest message it knows about. It cannot detect a message omitted from both live updates and the phone's reply, including a newer message never announced here. Compare important conversations with WhatsApp on your phone.

## Settings

Press `s` in the list for those about the chats, the notifications and each service. `ai1 config <key> <value>` changes the same ones, and is the only way for `image.protocol` and the folders in `advanced`:

| Setting                                                        | Values                                                      | Default      | What it does                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------- | ------------ | ------------------------------------------------------------------ |
| `chat.previews`                                                | `off`, `small`, `medium`, `large`                           | `medium`     | Photo, video and sticker sizes. Small previews have no frame       |
| `chat.chatsAtOnce`, `chat.messagesAtOnce`                      | a number from 10 to 200                                     | `30`         | How many load together, at the beginning and going back            |
| `chat.reels`                                                   | `true`, `false`                                             | `true`       | Show the reels people send you                                     |
| `chat.viewOnce`                                                | `true`, `false`                                             | `true`       | Allow opening view-once media                                      |
| `chat.sound`                                                   | `true`, `false`                                             | `true`       | Play videos with sound                                             |
| `chat.voiceSpeed`                                              | `1`, `1.5`, `2`                                             | `1`          | How fast voice messages play                                       |
| `chat.voiceAutoplay`                                           | `true`, `false`                                             | `true`       | Go on with the voice message sent right after                      |
| `chat.emoji`                                                   | `symbols`, `names`                                          | `symbols`    | Show emoji or their names in chats                                 |
| `chat.vimKeys`                                                 | `true`, `false`                                             | `false`      | `Esc` goes from writing to the messages                            |
| `notifications.desktop`                                        | `true`, `false`                                             | `false`      | Notify new messages in chats you aren't looking at                 |
| `notifications.sound`                                          | `true`, `false`                                             | `false`      | Play a sound with the notifications                                |
| `instagram.gifs`                                               | `true`, `false`                                             | `false`      | Show GIFs and stickers hosted by Giphy                             |
| `instagram.backgroundLimit`                                    | a number, `0` for no limit                                  | `20`         | Most requests the app makes on its own in an hour                  |
| `instagram.strictConnection`                                   | `true`, `false`                                             | `true`       | Talk only to the servers of Instagram, and of Giphy if GIFs are on |
| `telegram.backgroundLimit`                                     | a number, `0` for no limit                                  | `60`         | Most requests the app makes on its own in an hour                  |
| `whatsapp.sendTyping`                                          | `true`, `false`                                             | `true`       | Let people in the open WhatsApp chat see when you are typing       |
| `image.protocol`                                               | `kitty`, `iterm2`, `sixel`, `halfBlock`, `braille`, `ascii` | the best one | How the terminal draws pictures                                    |
| `advanced.dataDir`, `advanced.downloadDir`, `advanced.logsDir` | a folder                                                    | see below    | Where the app keeps its files                                      |

## Where the files are

| What                                                                     | Where                       |
| ------------------------------------------------------------------------ | --------------------------- |
| Settings                                                                 | `~/.config/ai1/config.yaml` |
| Encrypted sessions, and what you download                                | `~/.local/share/ai1`        |
| Logs, without messages: those older than two weeks go when the app opens | `~/.local/state/ai1/logs`   |

`XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` are respected.

What is in them, and what is not, is in [privacy.md](privacy.md).
