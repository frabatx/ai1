# What stays private, and how

## On this computer

| What                             | Where                                            | How long                                                     |
| -------------------------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| Messages, names, drafts          | Memory                                           | Until the app closes                                         |
| Photos, stickers, videos, voices | Memory                                           | Until something else takes their place, or the app closes    |
| What `d` and `:download` save    | Downloads folder                                 | Until you delete it                                          |
| Session of Instagram             | `<data>/instagram/<username>/session`, encrypted | Until `ai1 logout`, or until someone else logs in            |
| Codes and key of Telegram        | `<data>/telegram/session`, encrypted             | Until `ai1 logout`, or until someone else logs in            |
| Keys and chats of WhatsApp       | `<data>/whatsapp/account`, encrypted             | Until `ai1 logout`, or until the phone unlinks this computer |
| Pause asked by the service       | Next to the session                              | Has only a time and a number                                 |
| Settings                         | `config.yaml`                                    | Has the username, no secrets                                 |
| Logs                             | `<logs>/session-*.log`                           | Those older than two weeks go when the app opens             |

On macOS and Linux AI1 requests owner-only permissions for new private files. On Windows the files inherit the permissions of their directory. Keep the data and key in a private local user directory.

Photo preparation keeps the source in memory while its draft needs it to switch quality. Both sizes are fresh JPEGs with camera metadata removed. Only the prepared image and its preview can reach the connector. Mention suggestions use names already available in the chat and make no network requests.

- **Sessions** use AES-256-GCM with a random key in the macOS Keychain or in a file next to the data on Linux and Windows. Copying that file together with the session gives access to both. `AI1_KEY_FILE` puts the key elsewhere. AI1 checks owner and mode bits on macOS and Linux. It does not inspect Windows ACLs.
- **History checks** can ask the phone for recent messages in up to three WhatsApp chats while you are idle. If a recent reply in a direct chat refers to a missing message of yours, AI1 can ask your phone for the original by id in that chat. These extra ids stay in memory. Checking a closed chat sends no read receipts. The last check time stays in memory.
- **Quick replies on WhatsApp** can send a read receipt for messages visible when you sent the reply in a synced chat. Confirmation can arrive after you return to the list. Messages that arrive later stay unread until you see them.
- **The file of WhatsApp** has your number, the keys that open its messages, each with the id of who it is for, and for each chat its ids, the id and the time of the last message, how many are to read and for how long messages last. The ids can be phone numbers. No texts and no names, not even yours.
- **More windows**: a session removed or changed by another window is not written again by the ones still open. They take turns on each file (`storage/with-lock.ts`), and WhatsApp is open in only one of them. The turn is taken only from a program that is over: one that is suspended, or that was open while the computer slept, keeps it.
- **View-once media** is never saved, and its sender is always told. Of the one of WhatsApp, once it is opened, not even what is needed to get it again stays in memory, and an answer to it never has it inside.
- **WebP previews** use a local FFmpeg process. It receives bytes through a pipe, with no network or file input. The first frame stays in the same memory cache as photo previews. Only an explicit `:download` writes the received file to disk.
- **Sounds and videos** go to FFmpeg through a pipe. On Windows, decoded sound goes through another pipe to FFplay. When the index of an MP4 is at its end, `media/mp4-index.ts` moves it first in memory, so that FFmpeg needs no temporary file.
- **Copying text** with `y` sends the chosen text through a pipe to the system clipboard. Clipboard history and other apps may keep copies. AI1 leaves out view-once media, quotes and hidden reels. Selecting text alone leaves the clipboard untouched.
- **Windows PowerShell** writes text on a copy request, reads the clipboard on a paste request and checks the start time of processes that hold local file locks. Clipboard contents travel through a pipe and are never inserted into a command.
- **Desktop notifications** are off by default. When enabled, the chat title (including the group name when known) and message preview go through the system notification center, which can keep them. AI1 gets WhatsApp contact names from WhatsApp and keeps them in memory. It does not read the computer's address book.
- **Logs** have only words of the app, times, and the class of each error with its number or a code of the system (`describeError`), never its message: that can say who and what. Of the requests, `connectors/instagram/library-logs.ts` writes the address without names, numbers and searches, and the reason of a refusal when it is one of a few known codes, such as `login_required`.
- **Settings** written by hand that make no sense never show, play or send more than the defaults: `sound: "false"`, with the quotes, is off. `ai1 config` says which ones.

AI1 translates emoticons locally. Displaying an older message with emoji leaves the original message and its clipboard text unchanged.

AI1 keeps incoming typing indicators in memory for up to six seconds after the last update. Opening a WhatsApp chat requests updates for that chat over the existing connection. AI1 makes no such request when browsing the inbox.

WhatsApp shares typing by default. AI1 sends the chat address and a start or pause signal. Draft text and individual keystrokes stay on your computer. Turn off **Share typing** (`whatsapp.sendTyping`) to receive updates without sharing your own. AI1 sends no typing indicators on Instagram or Telegram.

## Video calls

Opening `:videocall` or viewing a ringing banner does not start capture. The banner may show the caller's name or number. `Ctrl+Y` opens the options. Answer with `a` for the microphone only or `v` for camera and microphone. Declining with `d` can stop ringing on all devices. `Esc` before answering only dismisses the prompt here. Starting an outgoing call with `c` can start capture **before** the other person answers. Mute stops sending audio. The microphone device may still be open and any active camera stays on. End a native call with `Esc`. AI1 does not save a recording. The service and the other participant may keep call history.

Call media use separate transports from the messaging connections below. Telegram requests relays and disables direct peer connections in NTgCalls. WhatsApp's isolated worker handles call signalling and media encryption. During a confirmed call only, AI1 opens native data channels to relay addresses supplied by the worker. The relay transport uses the library's certificate fingerprint. AI1 restricts the ports and excludes local and reserved IPv4 ranges. The media libraries and FFmpeg process untrusted incoming audio or video. Use current versions.

For Instagram, `o` passes the conversation URL to your default browser. It may keep the URL in its history and use a different Instagram account. AI1 passes no login credentials.

Pressing `b` starts a temporary listener on `127.0.0.1` and opens a local preview page. A random session token in the URL fragment is cleared from the page address on load. The local browser and processes that can read launch arguments may see it. The listener checks the host, origin and token before returning the Direct link or accepting frames. The page requests a tab or window without audio and refuses an entire screen or an unidentified source. Only after **Show in ai1** does it send raw 480 × 270 pixels to AI1. **Everything in the chosen tab or window may appear, even after the call ends.** Stop sharing before opening private content. Closing the preview page or pressing `Esc` in AI1 stops the preview. End the call separately in Instagram.

## While they travel

The HTTPS and WebSocket connections for Instagram and WhatsApp messages are checked (`connectors/secure-connections.ts`):

- the server must be one of that service (`connectors/instagram/known-servers.ts`, `connectors/whatsapp/worker/network.ts`);
- its certificate must come from one of the public authorities that Node.js brings with it, not from one added to the computer, and must belong to Meta.

Otherwise the connection is closed before anything is sent. A redirect is never followed. The proxies in the environment (`HTTPS_PROXY`) are not used, and if Node.js itself is told to use them (`NODE_USE_ENV_PROXY`) the app does not open. So a company proxy, or an antivirus that reads encrypted traffic, makes the app stop rather than go through it. `instagram.strictConnection` turns this off for who needs that proxy and trusts it; certificates are still checked by Node.js, with those added to the computer.

**Telegram** has a protocol of its own instead of certificates. The addresses of its servers and the keys that only they can answer to are written in the library, and nothing else is used: see [telegram.md](telegram.md#safety).

**WhatsApp** encrypts messages from one phone to the other, and its library runs in a process of its own, which reads only its own code and reaches only its own servers: see [whatsapp.md](whatsapp.md#a-process-of-its-own). There is no way to turn its checks off.

These checks are code of the app, in the same process as the libraries. They protect from mistakes, from a wrong address and from who gets in the middle. They don't stop a library written on purpose to get around them.

Instagram GIFs and stickers hosted by Giphy load only when `instagram.gifs` is on. Enabling this shares your IP address and the requested media with Giphy. What is opened in the browser with `o` follows the rules of the browser.

The settings (`s` in the list) show which servers of Instagram were reached and who they belong to.

## What this can't do

- A program that runs with your user, or who controls the computer, can read the screen, the keyboard and the memory of the app.
- Instagram and Telegram can read what you write, as with their own apps: the chats that are encrypted end to end are not supported there. WhatsApp can't, but it knows who you write to and when.
- Each library in `package.json`, apart from the one of WhatsApp, can do all that the app does: that is why there are few. The one of WhatsApp can't read files or start programs, but if it was written to do harm it could send elsewhere what it works with: the keys and the messages of WhatsApp.

## For who writes code

- Nothing of a message goes in a log, in a file or in a test. That includes names, ids and addresses of media. An error goes to the logger as it is, as the second argument: never put its message in the text.
- No telemetry, no servers other than those of the service.
- Never add something that hides from the others what the official app would show them.
