# WhatsApp

`source/connectors/whatsapp/` talks to WhatsApp as one of the linked devices of your phone, like WhatsApp Web, through [Baileys](https://github.com/WhiskeySockets/Baileys).

**The risk.** WhatsApp allows only its own apps: it can block the number of who uses another one, for some time or forever. `ai1 login whatsapp` says so, and goes on only if you write `yes`.

| File                                                            | What it does                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `client.ts`                                                     | The connector, on the side of the app                                |
| `login.ts`                                                      | Linking this computer, and unlinking it                              |
| `account.ts`, `account-store.ts`, `window-lock.ts`              | The keys on the disk, for one window at a time                       |
| `protocol.ts`, `worker-process.ts`                              | What the app and the process of WhatsApp say to each other           |
| `problems.ts`                                                   | What went wrong, in plain words                                      |
| `worker/main.ts`, `worker/network.ts`                           | Where that process starts, and which servers it can reach            |
| `worker/engine.ts`, `worker/library.ts`, `worker/keys.ts`       | Sending, receiving and connecting, with the library                  |
| `worker/outbox.ts`                                              | What was sent, until WhatsApp says that it has it                    |
| `worker/message-key.ts`, `worker/message-notes.ts`              | How a message is called, and what is known of one that is not here   |
| `worker/saved-chats.ts`                                         | What is kept of each chat when the app closes                        |
| `worker/chat-store.ts`, `worker/people.ts`, `worker/history.ts` | The chats in memory, who is who, and the old messages from the phone |
| `worker/message-parser.ts`, `worker/media.ts`                   | From the messages of WhatsApp to the types of `chat/types.ts`        |
| `worker/unwrap.ts`                                              | The only place that opens what a message is wrapped in               |

## Login

1. `ai1 login whatsapp` shows a QR code, which changes every few seconds. On the phone: Settings, Linked devices, Link a device.
2. Once the phone says yes the keys are saved, and the phone sends its recent chats. Login succeeds only after the process has finished and the last save is on the disk.
3. A login that stops half way deletes only what it has written: if another window has linked an account in the meantime, that one stays.
4. `ai1 logout whatsapp` unlinks this computer and removes the keys. If the phone can't be told, for example without a network, the keys are removed anyway and the command says to remove AI1 from the phone.

It can be unlinked from the phone too, in Settings, Linked devices: the app says so and removes the keys. WhatsApp also unlinks every computer when the phone isn't used for two weeks.

## A process of its own

The library runs in another process (`worker/`), started with the permissions of Node.js: it can read only the code of the app and of its libraries, can't write files or start programs, and doesn't get the environment variables. If it crashes, the other chats go on and it starts again, once the one before is really over. After 5 times in a row it stops, and the app says so.

- The app is the only one to read and write the keys. It gives them to the process at the start, and gets back what changes.
- Both check what the other says before using it. Problems travel as codes, because the text of an error could have names or numbers.
- `worker/network.ts` lets it reach only `whatsapp.net` and `whatsapp.com`, on the secure port, with a certificate that belongs to Meta. The library is loaded only after this is in place (`worker/main.ts`).
- This is code of ours inside the process and not a limit of the system: Node.js can only allow the network or refuse all of it. It protects from mistakes, wrong addresses and who gets in the middle, not from a library written on purpose to get around it.

## The keys

Each message changes the keys that open the next ones, so an old copy of them is of no use, and a lost key is a message that doesn't open anymore.

- WhatsApp is told that a message has arrived only after its keys are on the disk. The first time one can't be saved, the app stops WhatsApp and says why, rather than going on with keys that are not the ones on the disk. It starts again from those, and only if you ask: not on its own, also when the process ended right after.
- A login is good only once the last save is on the disk. If it isn't, the phone is told to forget this computer and nothing is left.
- Everything the account does (open, close, reconnect, log out) goes one at a time (`WhatsAppAccount.inTurn`). A new process starts, and another window gets in, only once the last process has really ended.
- A login that failed deletes only what it has written, and only once: what is there later can be of another window.
- Two programs with the same keys would spoil them, so only one window at a time has WhatsApp. The others say so, and the rest of the chats work there. A window that is only suspended, or left open while the computer slept, keeps its place: it is free again only when that program is over (`storage/with-lock.ts`).
- Of your profile only the number and the hidden id are kept, which WhatsApp needs to let this computer in. The name and the username are not, not even where the library writes them on its own (`Keys.saveCredentials`).

## Where the messages are

WhatsApp doesn't keep them on its servers: they are on the phone. The new ones come here too, while the old ones have to be asked to the phone.

No message is ever on this computer's disk. In the encrypted file, next to the keys, there are only the chats: their ids (which can be phone numbers, also former ones), the id and time of the last message, the ids of those to read (the latest 100 of each chat, and how many there are before them), and how long messages last. No texts, no names. Who a chat is with is saved as soon as it is known; the rest can wait 2 seconds.

The screen can still have a draft or a search result after the process starts again. So even for a chat with nothing in it, or one deleted on the phone, its id stays with the same person. A new owner of the number must never get that draft.

So when the app opens:

1. what arrived while it was closed comes from WhatsApp, with names, groups and the pinned, muted and archived chats;
2. the phone is asked for the latest message of each listed chat. A missing preview can be requested again after a minute;
3. opening a chat asks for the earlier messages, and retries the latest one separately if it has not arrived.

After an interruption the next delivery can be on the other side of a gap. When the chat is opened or refreshed, AI1 checks back from the new deliveries to the last message before the break, even if a whole page is already in memory. It asks for missing unread messages inside the page by id. These checks use the same time and request limits as loading older messages. A late answer for one break cannot close a gap from another.

When the saved last message is yours, AI1 keeps its id in memory even if a new delivery replaces the preview at startup. It can then ask for the original while it still belongs on the recent page.

In a direct chat, AI1 checks up to 50 recent messages for replies to your missing messages. It can request the recent page again, try the other address once if the phone number and hidden id are linked and the number has never changed hands in AI1, and ask for each missing original by id. A quote is only a hint. AI1 never inserts the quoted text as your message. It checks the returned message against the chat, sender and time range. A late answer can refresh the chat without a notification. An unanswered hint alone does not block read receipts. Use `:check` to try again.

The check looks for the earlier message in the same chat, a message from a previous second, or confirmation that the phone has reached the beginning. When several messages share a second, AI1 compares their ids and who sent them, and uses the order the phone returned. An empty reply or an access limit alone cannot close a gap. If a short page leaves room for known unread messages, AI1 requests them separately by id.

Baileys can ask the phone to recover a new message before AI1 sees any sign of it. These replies count as incoming messages. Replies to AI1's own history requests stay in the history and do not produce new message notifications.

Sending a reply keeps the current check anchored to the same message. A new delivery can still extend the gap. If the phone confirms the beginning of the conversation after a timeout, AI1 refreshes the chat even when the answer contains no messages.

While a check is pending or incomplete, the header shows `Sync delayed` and automatic read receipts wait. The bottom row stays available for shortcuts. Type `:check` or reopen the chat to retry. The phone can omit a message without saying so. In that case there may be no way to detect the gap.

After reconnection the open chat checks its recent page even without a new delivery. The same check runs on `:check` and on a timer while connected. It starts at the latest known message and asks the phone for earlier messages down to the start of the recent page, subject to the usual request limits. A restarted worker with no earlier boundary stops once it has filled the requested page. This can recover a missing middle message. It cannot discover a newer message that left no trace on this device or verify the entire account.

Once a minute the scheduler considers the three most recently visited chats that have messages. It picks one whose latest page was last requested at least five minutes ago. The open chat takes priority. A closed chat is eligible for 30 minutes after leaving it. A check does not renew that window. Checks in progress are shared. The scheduler skips services that are disconnected.

The app validates rows separately. A broken preview can be left out while the rest of the chat entry is still shown. The app warns about an incomplete list or page. A live message that fails validation triggers a reload if the chat id is valid. Invalid content stays out of the screen and logs.

If the phone is off or doesn't answer, the app says that they are only there. The phone may also not give the ones older than some weeks.

In memory there are at most 5000 messages, in all the chats together. Beyond that the oldest ones go away, starting from the chats you used the longest ago, and are asked to the phone again if you go back there. With thousands of chats this can be their last message too, which is asked again when the list shows them. Only the chat where you are going back can have more.

## One-to-one calls

For outgoing calls, after confirmation, the app checks that FFmpeg receives both camera and microphone input. The worker resolves the current recipient of the conversation and rejects groups, the user's own account and stale addresses. It uses Baileys VoIP for the offer, call state, encryption and media. Capture data goes to the worker only once the call is active.

A call manager listens on the linked account socket. The app receives a local offer number, a display name and the video flag. Group calls, voice chats and silenced offers do not trigger the banner. Before accepting or declining, the worker checks that the same offer is still ringing. Answering on another device or losing the connection removes it. Audio-only answers skip camera capture and video decoding.

The worker still has no native add-on or child process permission. The app supplies FFmpeg and the native relay transport. Each call has a separate identifier. Late events cannot reach the next call. The transport currently accepts IPv4 relay addresses on ports 3478 and 3480. Other relay configurations may fail. See [video calls](guide.md#video-calls).

## What works

- Contact names come from WhatsApp at startup. A saved name takes priority over history, group details and the person's own profile name (shown with `~`). A partial sync cannot erase a saved name. A contact removal from the phone clears it. A late name or confirmed link between a number and a hidden id refreshes the chat title, loaded messages and quotes.
- Incoming alerts identify the chat even before the list loads. A group change stays visible in the conversation without counting as a new message. A repeat of the last read message can restore its preview without a new alert when the chat has no unread messages and the id, participant and timestamp match.
- When you reply in AI1, WhatsApp can update the chat preview before confirming the send. AI1 matches the two by id. The asterisk clears once the messages you saw are marked as read. New arrivals and messages missing from the screen stay unread.
- A selected mention uses the person's current address, preferring their hidden id. The text and `mentionedJid` travel together with any reply context. Photo uploads use the chosen JPEG size, including for view once.

- Texts, links, answers, reactions, photos, videos, GIFs, voice messages, files and stickers. Sticker previews use the included PNG first or the downloadable WebP. Lottie stickers need an included picture.
- Messages changed, deleted for everyone or that disappear do the same here.
- Who has read, chats read or muted from the phone, and the archived ones in a folder of their own.
- Sending texts, answers, reactions, photos and videos, also to view once, and taking back a message for everyone.
- Search among the chats and the people already known.

## What doesn't, and why

- **View once**: WhatsApp gives them only to the phone, most of the time. The app says that one has come. When it does come here it opens once, and who sent it is told. One sign of protection is enough, even on a missing message or a later copy. It also stops downloads through an earlier, ordinary photo link. When two chats become one, what was opened in either stays closed. The process remembers the last 5000 openings in memory. After a restart it relies on the phone to say what was opened.
- **Several photos in one message**: for WhatsApp each is a message, and only some of them could arrive.
- **Polls, contacts, places, events and past call notices** are only told in words.
- **Channels and statuses**, also those of a group, are left out.
- **Previews of links**: making them means opening the site, which would know about you.

## What the others see

- Reading a message, opening a photo or listening to a voice message is told only by `markAsSeen` and `markAsOpened`, and only until the message that was really seen. What is to read is known by its id (`Chat.missed`), also when it is no longer in memory or the app was closed: each is told once, and seeing one never reads another. Of the ones beyond the latest 100, only those that came back from the phone are told. Typing alone sends no receipt. A confirmed reply can finish reading messages visible at the bottom of a synced chat when you pressed Enter, even if you immediately returned to the list. If you turned off read receipts on the phone, reading is not told; listening is, because WhatsApp always does.
- Opening a chat requests typing updates for that conversation. The app keeps `markOnlineOnConnect` off. A patch also prevents a profile name change from announcing you as online.
- With **Share typing** on (the default), editing a message sends `composing` to that chat. A pause, sending, clearing the text or leaving the composer sends `paused`. These signals go to the same address as a message. The other device may ignore them. Set `whatsapp.sendTyping` to `false` to turn off outgoing typing signals.
- While the app is open a signal without contents goes to WhatsApp every 30 seconds to keep the connection open. Recent history checks can also contact the phone during idle time.
- They can't tell that you wrote from here, but your phone lists AI1 among the linked devices.

## Things to know

- One person can have two ids: the phone number, and one that hides it (`@lid`). `People` keeps them together, so that there is one chat for each. A number can pass to someone else, the other id can't. So there are two questions, kept apart:
  - **Who is this chat with?** Decided once, saved at once, never changed. `ChatStore.getRecipient` is the only place that says who to write to: the hidden id if it is known, the number if it is still theirs, or nobody. Then the app refuses to send, rather than writing to the wrong person.
  - **Who has this number today?** Only to find the chat of a new message. Contacts, history and what the library remembers can be old: they can say who has a number nobody else had, never move it from one person to another. If they disagree, the number is of nobody until someone writes from it.
  - An old message goes in the chat it was asked for, or in the one of its hidden id. If it has only a number that was of two people, it goes in a chat you can read but not answer in.
- The id of a message is unique only in its chat, and who writes chooses it: it can even be the one of something you sent them. So a message is always looked for with its chat and with who of the two wrote it (`message-key.ts`), and the screen gets all three together (`toShownId`).
- WhatsApp can say something of a message that is not here yet: taken back, corrected, seen or opened. `ChatStore` remembers it (`message-notes.ts`), so an old answer of the phone never brings back what was taken back, and what was seen before the servers answered is seen.
- The other services don't wait for this one: after 8 seconds the app opens anyway, and asks for the chats again once WhatsApp is connected. Every request ends within half a minute, also with the phone off. Only photos and videos can take longer, depending on their size.
- If the answer to something sent is lost, it may have arrived. A text or a photo tried again has the same id (it comes from `sendingId`), so who already has it doesn't see it twice. Nothing is sent again on its own. "Not sent" is said only when WhatsApp refused it, or it never left, and no attempt before can have made it: a refusal says nothing of the time before (`Engine.sendOnce`, and `WhatsAppClient.sendOnce` for when the process has started again in between). If it turns out to be there while a photo is uploaded again, it doesn't leave twice. If the yes of WhatsApp comes later, for that chat and that message, it appears in the chat; after a day it is no longer waited for.
- After a drop it connects again after 2 seconds, then waits twice as long each time up to 2 minutes, and never gives up. It stops only if this computer was unlinked, the number was blocked, the keys are used somewhere else or WhatsApp wants a newer version.
- The worker checks its clock every 10 seconds. A gap of over 30 seconds without a recent connection update, or 150 seconds stuck offline without a status change, triggers a fresh connection using the same account. Pressing `r` while offline asks the worker to try now.
- If the chat list times out, AI1 checks whether the worker can answer locally. Any response cancels the check. Ten more seconds of silence cause the usual worker restart, with extra time if the computer slept during the check. This check sends nothing to WhatsApp.
- `patches/baileys+*.patch` changes two things in the library: the one above, and telling when a view-once photo has come without its content.
- A voice message heard on the phone is no longer to hear here too, but not in groups: there the library doesn't tell listening from reading.
- Tests use made-up numbers and a made-up phone. Never connect to WhatsApp from a test.
