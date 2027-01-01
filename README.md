<p align="center">
  <img src="docs/readme/cover.png" alt="AI1: the list of chats and an open conversation, in the terminal" width="100%">
</p>

<p align="center">
  <b>Answer your friends without picking up the phone.</b><br>
  Your chats in a terminal window, with photos, videos and voice messages. Nothing else to look at.
</p>

<p align="center">
  <img alt="Made on macOS" src="https://img.shields.io/badge/made%20on-macOS-black?logo=apple">
  <img alt="Node.js 22 or 24" src="https://img.shields.io/badge/Node.js-22%20%7C%2024-5FA04E?logo=nodedotjs&logoColor=white">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-2ea44f">
  <img alt="Unofficial" src="https://img.shields.io/badge/unofficial-not%20by%20Meta%20or%20Telegram-orange">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6f42c1">
</p>

<p align="center">
  <a href="#stay-on-what-you-are-doing"><b>Why</b></a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#who-can-read-your-messages">Security</a> ·
  <a href="#try-it-without-an-account">Try it</a> ·
  <a href="#install">Install</a> ·
  <a href="docs/guide.md">Guide</a>
</p>

AI1 stands for **all in one**: one screen for the chats of every service. It speaks **Instagram**, **Telegram** and **WhatsApp**, all in one list or each on its own. You log in only to the ones you use.

> [!WARNING]
> **This is not an official app.** It is an independent project, not affiliated with, authorized or endorsed by Instagram, WhatsApp, Meta or Telegram. Telegram allows other apps, the other two don't: they can limit your account, and WhatsApp can block your number for good. Use it at your own risk.

---

## Stay on what you are doing

You are working. The phone lights up, you pick it up to answer one message, and ten minutes later you are still there, looking at something you never asked for.

AI1 keeps the message and leaves out the rest. It is a window next to your work: a row for each chat, you answer, you go back.

| With the phone in your hand                      | With AI1                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| You open it for a message and land on a feed     | It opens on your chats. There is no feed and no stories to browse                   |
| Stories, suggestions, one more reel              | Only what people send you. You can hide the reels too                               |
| A buzz for everything                            | Desktop notifications are off until you turn them on                                |
| To listen to a voice message you stop everything | It plays while you write, to the same person or to someone else                     |
| You leave the keyboard                           | You don't have to: there is a key for it, and the last row suggests the useful ones |

## What it does

<p align="center">
  <img src="docs/readme/voice.gif" alt="A voice message plays while an answer is written, first in the same chat and then in another one" width="820">
  <br><sub><b>Listen and write at the same time:</b> the voice goes on, at the speed you like, while you answer someone else</sub>
</p>

- **All together.** The chats of every service in one list, the latest first, with two letters that say where each comes from. A number shows one service at a time, with its folders. If one is offline, the others go on.
- **Messages.** Read, write, reply, react with an emoji, take back what you sent. See when someone is typing if the service shares it. WhatsApp also shares your typing by default. You can turn it off in settings. What you don't finish stays there as a draft. Chats you have already opened are there at once.
- **WhatsApp history checks.** AI1 periodically asks your phone for recent messages in up to three chats you visited. The header shows the last successful check. Use `:check` to try again now. A message missing from both live updates and the phone's reply can still go undetected.
- **Video calls (experimental).** In a private WhatsApp or Telegram chat, type `:videocall` and confirm with `c` to call from the terminal. For Instagram, press `o` to open Direct in your browser and start the call there. See the [device requirements and controls](docs/guide.md#video-calls).
- **Voice messages.** They play inside the conversation, with their wave, at 1x, 1.5x or 2x. When one ends, the next one of the same person starts.
- **Photos and videos.** You see them in the terminal, framed in the chat or on the whole window. On Instagram also the posts, reels and stories people send you.
- **Send photos and videos.** Paste or drop as many as you want, go on writing while they leave, and choose how long they stay: in the chat, to view once or, for the photos on Instagram, to replay. `Tab` shows what the service of that chat allows.
- **Read and unread.** A chat is marked as seen when its last messages are on screen and the window is in front, if the terminal can tell, as Ghostty does. You can also put it back among those to read.

<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <img src="docs/readme/video.gif" alt="A video of a sailing boat plays inside the terminal">
      <br><sub><b>Videos</b> play inside the terminal</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <img src="docs/readme/photo.png" alt="A photo of the mountains fills the terminal window">
      <br><sub><b>Photos</b> on the whole window</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top" align="center">
      <img src="docs/readme/send-photo.png" alt="A pasted photo above the message, with the choices: keep in chat, view once, allow replay">
      <br><sub><b>Paste a photo</b> and choose how long it stays</sub>
    </td>
    <td width="50%" valign="top" align="center">
      <img src="docs/readme/view-once.png" alt="Before a view-once photo is opened, the app says that the sender will be told">
      <br><sub><b>View once:</b> it asks first, and tells the sender as the official app does</sub>
    </td>
  </tr>
</table>

The pictures are of the real app. The people, the chats and the numbers in them are made up.

## Who can read your messages

An unofficial app has to earn your trust before you give it your chats. This is what it does so that nobody new gets to read them.

```mermaid
flowchart LR
    A["AI1<br/>on your computer"] --> B{"Is it really<br/>who it says?"}
    B -- "No: a proxy, an antivirus,<br/>an unknown server" --> D["Closed before<br/>anything is sent"]
    B -- "Yes: a server of that service,<br/>that can prove it" --> C["Your messages<br/>go through"]
```

- **It checks who answers.** Every connection to Instagram and WhatsApp must reach one of their servers, with a certificate that belongs to Meta and comes from a public authority. For Telegram the addresses and the keys of its servers are written in the app. If something in the middle tries to read the traffic, such as a company proxy, the app stops instead of going through it. Only for Instagram you can turn this off.
- **Your messages are not written to the disk.** Messages, photos, videos and voices stay in memory and go away when you close it. Only what you choose to download is saved. Desktop notifications start turned off, because the system can keep them.
- **What keeps you logged in is encrypted.** On a Mac the key is in the Keychain. Passwords are never kept.
- **WhatsApp stays apart.** The library that speaks its language runs in a process of its own, that can't read your files, start programs or see the other chats.
- **Nobody else is told.** There is no telemetry and no server of this project. The app talks only to the services you logged in to. Instagram GIFs and stickers hosted by Giphy load only when you turn on GIFs.
- **The logs don't know your friends.** No messages and no names in them. Those older than two weeks are deleted when you open the app.
- **Background activity.** New messages arrive over a live connection. WhatsApp also checks recent history one chat at a time. When a connection drops, AI1 retries at increasing intervals.

You don't have to take it on trust: the settings show how each service is doing, with the servers of Instagram that were checked and how many requests were counted.

<p align="center">
  <img src="docs/readme/settings.png" alt="The settings, with the servers that were checked and the number of requests" width="640">
  <br><sub>An example: the numbers are made up, and there is nothing of a real account in it</sub>
</p>

What it can't do is just as important: Instagram and Telegram can still read what you write, as with their own apps, and a program that runs on your computer with your user can see what you see. All the details are in [What stays private, and how](docs/privacy.md).

---

## Try it without an account

The demo is the same screen with made-up chats of the three services, like the ones in these pictures, and connects to nothing. The settings are the ones of the real app, and pasting and downloading work on your computer as usual.

```bash
git clone https://github.com/frabatx/ai1.git
cd ai1
npm ci
npm run demo
```

## Install

You need [Node.js](https://nodejs.org) 22 or 24, up to date, [FFmpeg](https://ffmpeg.org) for videos, voice messages and WebP stickers, and a terminal that can show pictures, such as [Ghostty](https://ghostty.org) or [Kitty](https://sw.kovidgoyal.net/kitty/). From the same folder:

```bash
npm run build
npm link                # makes the ai1 command

ai1 login instagram     # asks for username, password and, if needed, the code
ai1 login telegram      # asks for two codes, free, and shows a QR code for the phone
ai1 login whatsapp      # shows a QR code for the phone
ai1                     # opens your chats
```

AI1 is developed on macOS and tested on Linux. For Windows Terminal, see [PowerShell setup](docs/guide.md#windows-terminal). Native Windows support is experimental. The [guide](docs/guide.md) covers the two codes for Telegram, updates and removal.

## The keys to start with

The last row of the screen suggests the keys that are useful at that moment, so there is nothing to learn by heart.

| Key           | What it does                                                        |
| ------------- | ------------------------------------------------------------------- |
| `h` / `:help` | Show all shortcuts from the list or messages, or while writing      |
| `Enter`       | Opens a chat, sends a message, plays a voice, opens a photo         |
| `1` to `4`    | All the chats, or those of one service                              |
| `Tab`         | From writing to the messages, and back                              |
| `j` `k`       | Move among chats and messages, as the arrows do                     |
| `v` `y`       | Select lines with `v`, move with `j`/`k`, copy with `y`             |
| `:sm`         | Choose an emoji for the message with the arrows and `Tab`           |
| `r` `a`       | Reply to a message, react to it                                     |
| `Ctrl+V`      | Attaches the photos and videos you copied                           |
| `Ctrl+G`      | Switches attached photos between standard and full resolution       |
| `@`           | Mentions someone while writing. Choose with the arrows and `Tab`    |
| `Ctrl+P`      | Pauses a voice message, also while you write. `Ctrl+S` is its speed |
| `u`           | Marks a chat as read or unread                                      |
| `s` `Esc` `q` | Settings, back, quit                                                |

The mouse works too. All the keys, the commands and the settings are in the [guide](docs/guide.md#keys).

## Good to know

- **Chats encrypted end to end** on Instagram, and the secret ones on Telegram, are not supported.
- **The old messages of WhatsApp** are only on your phone: it has to be on and connected to show them. WhatsApp also works in one window of AI1 at a time.
- **Stickers** appear in WhatsApp, Telegram and Instagram chats when a picture or a still is available. Animated stickers show a still when possible. For stickers hosted by Giphy, turn on `Instagram → GIFs` in `:settings` and reopen the chat.
- **The feed and browsing stories** are left out on purpose. A story that someone sends you in a chat is there on Instagram; Telegram only says that there is one.
- **Video messages** need a terminal with the Kitty graphics protocol. Live calls can also display a lower resolution picture using coloured text.
- **It is a chat for people.** Contributions for bots, mass messages or collecting data are not accepted.

## What's next

These features are planned. Capture will start only on request, with a visible indicator and a way to cancel. Review a recording or edit a dictated draft before sending it.

- [ ] **Record a voice message** in the chat, listen back, record again or discard it.
- [ ] **Dictate a reply** into an editable draft with local speech recognition.
- [ ] **Transcribe a received voice message** on demand, with the text below it in memory.
- [ ] **Take a photo** with a preview, a timer and the existing photo quality choices.
- [ ] **Record a short video** with sound, a duration counter and playback before sending.

The same controls should work across services wherever they accept the media. The capture and speech engines will depend on the machine.

| System  | Microphone and camera                              | Local speech recognition                      |
| ------- | -------------------------------------------------- | --------------------------------------------- |
| macOS   | AVFoundation                                       | MLX Whisper on Apple Silicon, CPU fallback    |
| Linux   | PipeWire or PulseAudio for sound, V4L2 for cameras | whisper.cpp on CPU, optional GPU acceleration |
| Windows | WASAPI for sound, Media Foundation for cameras     | whisper.cpp on CPU, optional GPU acceleration |

Also planned are sticker animations, the original sender of forwarded messages and reaction counts in large groups.

---

## AI full disclosure

AI1 is written with strong help from AI coding agents (Claude Code and Codex), with a person deciding what to build, using it and finding what breaks. Before the code is published, a second model goes through it looking for security problems and for anything that is not needed. If you don't want AI-written code, AI1 isn't for you.

## Under the hood

- [CONTRIBUTING.md](CONTRIBUTING.md): how the project is made and how to work on it.
- [docs/connectors.md](docs/connectors.md): how to add a service. [Telegram](docs/telegram.md) and [WhatsApp](docs/whatsapp.md) have a page of their own.
- [docs/interface.md](docs/interface.md): how the screen behaves, and why.
- [docs/privacy.md](docs/privacy.md): what stays private, and how.

## Credits

AI1 started from [instagram-cli](https://github.com/supreme-gg-gg/instagram-cli) by Jet Chiang and James Zheng: the access to Instagram and a part of the screen come from there. If you want feeds, stories, or commands for scripts, that is the project to look at.

It stands on [Ink](https://github.com/vadimdemedes/ink), [Ink Picture](https://github.com/endernoke/ink-picture), [instagram-private-api](https://github.com/dilame/instagram-private-api), [instagram_mqtt](https://github.com/Nerixyz/instagram_mqtt), [mtcute](https://github.com/mtcute/mtcute), [Baileys](https://github.com/WhiskeySockets/Baileys) and, for the login to Instagram, on what [instagrapi](https://github.com/subzeroid/instagrapi) found out.

[MIT](LICENSE)
