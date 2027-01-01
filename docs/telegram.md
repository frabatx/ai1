# Telegram

`source/connectors/telegram/` talks to Telegram as one more device of yours, next to the phone, with the protocol of Telegram itself. It does so through [mtcute](https://github.com/mtcute/mtcute).

## Logging in

Telegram lets everybody use an app of their own, but wants to know which one it is. So the first time you need two codes, that are free and only yours:

1. Open [my.telegram.org](https://my.telegram.org) and enter your phone number. The code to log in arrives inside the app of Telegram, not with a text message.
2. Choose **API development tools**. Give a title and a short name, such as "My terminal" and "myterminal". The rest can stay as it is.
3. Keep the page open: you need **App api_id**, a number, and **App api_hash**, 32 letters and numbers.

Then:

1. Run `ai1 login telegram` and copy there the two codes.
2. On the phone open Telegram, go to **Settings, Devices, Link Desktop Device** and frame the code on the screen. It changes by itself every half a minute.
3. If your account has two-step verification, write its password.

From then on `ai1` opens your chats. To log in again, or with another account: `ai1 login telegram --new`. The two codes are asked for only once, until you log out.

## Leaving

- `ai1 logout telegram` ends the session on Telegram and removes it from the computer, together with the two codes. Without a network it is removed only from the computer, and the app says so.
- From the phone: **Settings, Devices**, choose **AI1**, then **Terminate Session**. The app notices, and asks you to log in again.

## What works

| What                | How                                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List                | People, groups, channels and Saved Messages; pinned, muted, to read, marked by hand. The folders you made on the phone, and the archive                    |
| Search              | Chats by name, also old ones; people by name or username                                                                                                   |
| Messages            | Texts, photos, videos, round videos, GIFs, sticker previews, voice messages, files, links, replies, captions, reactions, corrected and taken back messages |
| Live                | What arrives, what is corrected or taken back, reactions, who has read, what you read or mute on the phone                                                 |
| Sending             | Texts and replies, reactions, up to 10 photos and videos together. To a person also photos and videos to view once                                         |
| Taking back         | What you sent, for everybody                                                                                                                               |
| After interruptions | It connects again on its own and asks for what was missed. A chat that changed too much meanwhile is asked for again when you open it                      |

A link hidden behind other words is written next to them: `here (https://example.com)`.

### Experimental video calls

The client checks the participant and age of incoming requests. It drops the prompt if a matching update ends the call or another device answers. Answering starts the media process and sends `phone.acceptCall`. Only a matching confirmation can connect it. Audio-only answers leave the camera off.

Use `:videocall` in a conversation with another person. The connected client handles Telegram requests and matches updates by call ID. A separate NTgCalls process handles the devices, key exchange and relayed media for one call. It receives no Telegram session. Leaving the call terminates the process and discards the call, including when its ID arrives late. See [video calls](guide.md#video-calls).

## What does not, and why

| What                                                                      | Why                                                                                                 |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Secret chats                                                              | They live only on the phone that started them                                                       |
| Animated and video stickers                                               | The chat shows the supplied still, or the emoji when there is no still                              |
| Voice messages and files to open once                                     | They are gone as soon as they are opened: the app only says that there is one                       |
| Past call notices, stories, polls to answer, games, payments, bot buttons | The app says what they are. Open them from the phone                                                |
| Topics of the big groups                                                  | All of them are together, as one chat                                                               |
| Drafts                                                                    | Those written here stay here, those of the phone stay there                                         |
| Chats moved to another folder on the phone                                | New folders and names change at once. Which chats are in them is seen when the list is loaded again |
| Files that are not photos or videos                                       | They can be saved, not sent                                                                         |
| Who has read in a group                                                   | Telegram says that someone did, not who: the app says nothing                                       |

## What stays on the computer

Only one file, `<data>/telegram/session`: the two codes and the key that keeps you logged in. It is encrypted, with a key that is in the Keychain on macOS (see [privacy.md](privacy.md)).

Everything else is only in memory: messages, names, phone numbers and contacts are gone when the app closes. Most apps made with this kind of library write them in a database: here there is none. What that costs is that the list of chats is asked for each time the app opens, and that a chat has to come with a list or a search before something can be sent there.

## Requests

- What arrives comes through one connection that stays open: an idle app asks for nothing. Every half a minute it checks that the connection is still there, which is not a request.
- What you do always goes through. What the app does on its own stays under `telegram.backgroundLimit` in an hour. The only thing that cannot be put off is asking for what was missed during an interruption, or messages would be lost.
- When Telegram asks to wait, waits up to ten seconds go by in silence. For longer ones the app says how long, does not ask for the same thing before then, and stops what it does on its own.
- Each request ends within half a minute, also if the network lets nothing through. What you ask for can need more than one, and then it can take longer: an album has some for each photo and one to send them all, and a long list of chats has one for each page. Photos and files can take longer too, as long as each of them goes on. Asking for what was missed during an interruption has no limit: it goes on until there is an answer.
- When a message gets no answer, nobody knows whether it arrived: the app says so, and the message goes back to where you write. Sent again as it is, it leaves with the same number, and Telegram takes each number only once. If you change it, or write the same words again, it is another message.
- Sometimes Telegram says that it already has a message, or refuses it the second time, and never says what happened the first one. Then the app does not guess: it asks you to check the chat.
- With a slow network the app opens anyway after 8 seconds, and the chats of Telegram come when they can.
- If the connection drops it opens again after 2 seconds, then waits twice as long each time up to 2 minutes, and never gives up.
- When Telegram no longer knows the key, everything stops until you log in again.

## Safety

- It connects only to the addresses of Telegram that are written in the library. Telegram is not asked for others, and those it suggests while talking are not used. If all of them changed, the app would need an update.
- It uses no proxy, and photos and files come through the same connection: never from an address on the web.
- What was written in a message, in a name, in a reaction or in the name of a file is cleaned before it is shown. The name of a file can never say in which folder to save it.
- Nothing is told to the others on its own. A chat is marked as read only while you read it. Who sent something to view once, or a voice message, knows it only when you open it or listen to it, as with the app of Telegram.

## For who writes code

| File                                                     | What it does                                                      |
| -------------------------------------------------------- | ----------------------------------------------------------------- |
| `client.ts`                                              | The connector, that puts the others together                      |
| `login.ts`, `session.ts`                                 | Logging in and out, and the file with the key                     |
| `library.ts`, `platform.ts`                              | How mtcute is set up: only memory, only known servers             |
| `connection.ts`, `missed-updates.ts`                     | The connection, how it comes back, and what was missed            |
| `request-guard.ts`, `requests.ts`                        | Counts and limits the requests, and what they have in common      |
| `memory.ts`, `chats.ts`, `people.ts`, `journal.ts`       | What is known until the app closes                                |
| `chat-lists.ts`, `folders.ts`, `history.ts`, `search.ts` | What the user asks for                                            |
| `live-updates.ts`                                        | What happens on its own                                           |
| `sender.ts`, `downloads.ts`                              | Texts, photos and videos on their way out, files on their way in  |
| `message-parser.ts`, `media-parser.ts`, `errors.ts`      | From the answers of Telegram to the types and words of the screen |

Things to know:

- The packages are `@mtcute/core` and `@mtcute/wasm`, without `@mtcute/node`: that one would install a database that downloads a program. `platform.ts` has the few parts of it that are needed.
- The same number is given to messages of different chats. The ids of the app have both: `<chat>/<number>`. When messages of people and small groups are taken back Telegram gives only the numbers, and the chat is found among the messages in memory.
- Each message leaves with the number that the screen gives it (`sendingId`, that Telegram calls `randomId`). Only `updateMessageID` says which message it became, in the answer or later on its own: a message is never recognized by what it says. Once the request that sends it has left, only a refusal of Telegram (a `4xx` with its reason) says that it was not sent. Anything else that goes wrong leaves it uncertain, also if the next attempt is refused: see `isRefusal`.
- An answer can be written before something happens, and come after it. `journal.ts` keeps what happened in the last minutes, and it is done again on what the answer brings. Two answers can also come in the opposite order: of the same message, chat or person the one asked last counts. So who asks for something has to say when they asked (`askedAt`).
- What was opened stays opened, and a chat is read only when Telegram was told or when it says so: writing in a chat does not read it. How many messages are to read comes from Telegram, and those known here can be fewer: the number goes to zero only when the last message of the chat is read, or when no other can be left. When in doubt the chat stays to read.
- The photos and videos of an album are uploaded one by one, then a single request puts them all in the chat. Full-size photos that stay in the chat go as JPEG documents in separate albums. View-once photos always use the photo timer.
- A mention uses `inputMessageEntityMentionName`. A group author without a full peer record can be identified through a message they wrote in that chat.
- A late read receipt cannot move the last message seen backwards. When a whole page is taken back, the oldest messages still in memory cannot tell where the chat ends. If asking for one message shows it was taken back, its preview goes away too.
- The permission to download a file lasts a few hours. When it is over, its message is asked for again.
- Telegram counts everything that happens (`pts`), for nothing to be missed. What the app does counts too, so its answers have to be given back to the library: see `noteCount` and `askToSendText`.
- When it stops waiting the library says `400 TIMEOUT`, as if Telegram had refused. It means that nobody knows: see `explain`.
- After an interruption hundreds of channels can have changed. Only those already followed, and no more than ten, are caught up with one by one. For the others there is `incomplete`.
- The tests use a made-up server (`tests/_telegram.ts`), and fail if something tries to connect.
