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
| `worker/chat-store.ts`, `worker/people.ts`, `worker/history.ts` | The chats in memory, who is who, and the old messages from the phone |
| `worker/message-parser.ts`, `worker/media.ts`                   | From the messages of WhatsApp to the types of `chat/types.ts`        |

## Login

1. `ai1 login whatsapp` shows a QR code, which changes every few seconds. On the phone: Settings, Linked devices, Link a device.
2. Once the phone says yes the keys are saved, and the phone sends its recent chats.
3. `ai1 logout whatsapp` unlinks this computer and removes the keys. If the phone can't be told, for example without a network, the keys are removed anyway and the command says to remove AI1 from the phone.

It can be unlinked from the phone too, in Settings, Linked devices: the app says so and removes the keys. WhatsApp also unlinks every computer when the phone isn't used for two weeks.

## A process of its own

The library runs in another process (`worker/`), started with the permissions of Node.js: it can read only the code of the app and of its libraries, can't write files or start programs, and doesn't get the environment variables. If it crashes, the other chats go on and it starts again.

- The app is the only one to read and write the keys. It gives them to the process at the start, and gets back what changes.
- Both check what the other says before using it. Problems travel as codes, because the text of an error could have names or numbers.
- `worker/network.ts` lets it reach only `whatsapp.net` and `whatsapp.com`, on the secure port, with a certificate that belongs to Meta. This is code of ours inside the process and not a limit of the system: Node.js can only allow the network or refuse all of it.

## The keys

Each message changes the keys that open the next ones, so an old copy of them is of no use, and a lost key is a message that doesn't open anymore.

- WhatsApp is told that a message has arrived only after its keys are on the disk. If they can't be saved, the app stops WhatsApp and says why.
- Two programs with the same keys would spoil them, so only one window at a time has WhatsApp. The others say so, and the rest of the chats work there.

## Where the messages are

WhatsApp doesn't keep them on its servers: they are on the phone. The new ones come here too, while the old ones have to be asked to the phone.

No message is ever on this computer's disk. In the encrypted file, next to the keys, there are only the chats: their ids (which can be phone numbers), the id and time of the last message, until when you have read, and how long messages last. No texts, no names.

So when the app opens:

1. what arrived while it was closed comes from WhatsApp, with names, groups and the pinned, muted and archived chats;
2. the last message of the chats in the list is asked to the phone, once;
3. opening a chat asks the phone for the messages before.

If the phone is off or doesn't answer, the app says that they are only there. The phone may also not give the ones older than some weeks.

## What works

- Texts, links, answers, reactions, photos, videos, GIFs, voice messages, files, and stickers when a picture comes with them.
- Messages changed, deleted for everyone or that disappear do the same here.
- Who has read, chats read or muted from the phone, and the archived ones in a folder of their own.
- Sending texts, answers, reactions, photos and videos, also to view once, and taking back a message for everyone.
- Search among the chats and the people already known.

## What doesn't, and why

- **View once**: WhatsApp gives them only to the phone, most of the time. The app says that one has come.
- **Several photos in one message**: for WhatsApp each is a message, and only some of them could arrive.
- **Polls, contacts, places, events and calls** are only told in words.
- **Channels and statuses** are left out.
- **Previews of links**: making them means opening the site, which would know about you.

## What the others see

- Reading a message, opening a photo or listening to a voice message is told only by `markAsSeen` and `markAsOpened`. If you turned off read receipts on the phone, reading is not told; listening is, because WhatsApp always does.
- The app never says that you are online or writing. The library did say it when your profile name changed: `patches/` fixes that.
- They can't tell that you wrote from here, but your phone lists AI1 among the linked devices.

## Things to know

- One person can have two ids: the phone number, and one that hides it (`@lid`). `People` keeps them together, so that there is one chat for each.
- The id of a message is unique only in its chat, and who writes chooses it. So the screen gets it with that of the chat before (`toShownId`), and in another chat it finds nothing.
- The other services don't wait for this one: after 8 seconds the app opens anyway, and asks for the chats again once WhatsApp is connected. Every request ends within half a minute, also with the phone off. Only photos and videos can take longer, depending on their size.
- If the answer to something sent is lost, it may have arrived. A photo tried again has the same id, so who already has it doesn't see it twice. A text is not sent again on its own.
- After a drop it connects again after 2 seconds, then waits twice as long each time up to 2 minutes, and never gives up. It stops only if this computer was unlinked, the number was blocked, the keys are used somewhere else or WhatsApp wants a newer version.
- `patches/baileys+*.patch` changes two things in the library: the one above, and telling when a view-once photo has come without its content.
- A voice message heard on the phone is no longer to hear here too, but not in groups: there the library doesn't tell listening from reading.
- Tests use made-up numbers and a made-up phone. Never connect to WhatsApp from a test.
