# Connectors

A connector is what stands between the screen and a messaging service, and has the type `Connector` (`source/chat/connector.ts`). The screen talks to the `Hub` (`source/chat/hub.ts`), which has all the connectors that are open and looks like a single one: it never asks which service it is talking to, and never looks inside what it is given to keep, such as a `ref` or a `cursor`.

```mermaid
graph LR
    UI["ui: the screen"] --> H["chat/hub.ts: Hub"]
    H --> I["connectors/instagram"]
    H --> T["connectors/telegram"]
    H --> W["connectors/whatsapp"]
    H --> D["demo: made-up chats"]
```

Two services can call different things with the same id. The `Hub` puts the name of the service before each id, as in `telegram:42`, and takes it away before asking the connector: so an answer can only go to the chat it was written for, and a connector knows only its own ids.

## What to give

- **Who it is**, in the `info` of its `Service`: its name, two letters for the rows of the list and its colours, which go around what people share. The first one is also that of the two letters, so it has to be easy to read on a dark background.
- **Data** in the neutral types of `chat/types.ts`: `Thread`, `Message`, `MediaFile` and the others. The ids are the ones of the service. That of a message is unique among all the chats: if for the service it is not, the connector adds that of the chat.
- A latest message page with `isIncomplete: true` contains what could be fetched, with a possible gap. The screen keeps previous messages, warns the user and waits for a complete answer before marking the chat read. A `cursor` alone only says there are older messages.
- A partial `ThreadPage` sets `isIncomplete` so missing rows cannot erase previously loaded chats. The optional `recheck` flag asks for a fresh page after reconnection, on `:check` or during a scheduled check. A service opts in to scheduled checks with `ServiceInfo.historyCheckMs`. Return `MessagePage.wasChecked` only when the service actually checked the recent history. A cached page cannot advance the displayed time.
- **Events** for what arrives on its own: `message`, `reaction`, `seen`, `activity` for something to read that is not a message, `change` for a message that is no longer as it was, `removal` for those taken back, `thread` for a chat read, muted or moved on another device, `incomplete` when something came but not whole, `folders` when they are no longer the same, `status` and `problem` about the connection.
- **Folders**, at least one, which is there from the beginning: the others can come later, with the event `folders`. The first is also in the list with the chats of all the services. The one with `isRequests` has the chats of who waits to be accepted: nothing leaves for them before.
- **Settings and report**: what can be changed only for that service, with keys such as `telegram.something`, and the lines about how it is doing.

A live message can include `threadInfo` with the title, group flag and mute state for alerts before the chat list loads. Mark a service event such as a group rename with `isService` so it stays in history without generating an unread message or alert. A placeholder for an actual message still counts as a message.

A connector can emit `typing` with `threadId`, `userId`, an optional `username` and `isTyping` when the service reports that someone else starts or stops writing. Use the same IDs as for incoming messages. Ignore the local user. The screen expires these events if a stop never arrives.

The optional `updateTyping(threadId, action)` handles `subscribe` when a chat opens or reconnects, and `start` and `stop` for the user's typing. Return true when the signal was sent. Use the same recipient checks as for an outgoing message. Never queue a hint across a disconnect. A failed hint must leave the message and connection alone.

## What to respect

- `getMentionUsers` can refine the suggestions from known members and recent authors. A selection in `TextOptions.mentions` carries a service-local user id and a UTF-16 offset and length in the final text. Retries preserve the selection. Typed names alone do not supply ids.
- `Photo.quality` records the size chosen for this send. Full resolution retains the input dimensions. A disappearing attachment must always keep its requested lifetime, even on a service that normally sends full-size photos as files.

- `open` says who is logged in, and does not wait for a network that does not answer: the live connection goes on opening on its own. The first screen waits for every service.
- Every request ends, with an answer or an error, within half a minute or so.
- `getThreads` and `getMessages` say how many to get (`limit`): that many come, if there are, and all together. If the service gives fewer at a time, the connector asks again before answering, so that the list does not grow under the eyes of the user.
- `sendText` gets a `sendingId`, which is the same only when the same text is tried again: a service that can tell uses it to take the text once, without comparing what it says. The same `sendingId` always comes back with the same content: the same words and the same answer or, for photos and videos, the same time to see them and the same others in its group.
- `sendMedia` sends up to `maxMediaTogether` photos and videos, and the screen makes more messages of the others. More than 1 only if they all arrive or none does: whoever tries again must not send some of them twice. For that they also keep the same `sendingId`, as long as nothing says that they were refused and the user changes them.
- An error has a message for people, in plain words: the screen shows it as it is. `utils/error-text.ts` says whether the network is the reason, and then the screen tries again on its own.
- If something may have been sent without anyone saying so, throw `UncertainSendError` (`chat/send-problem.ts`): the screen says to check the chat before trying again.
- Work that the user did not ask for comes through `runInBackground`, where the connector can limit it. While nothing happens there must be no requests. The only exception is the signal without contents that keeps a live connection open, about every 30 seconds: without it nobody would notice that it dropped.
- `markAsSeen` and `markAsOpened` are the only ways to tell the others that something was read. A connector never does it on its own.
- Where who sends a voice message can see whether it was heard, those still to hear have `isUnheard`: `markAsOpened` is called for them when the sound starts. Where nobody can see it there is no `isUnheard`, and nothing is told.
- Media is given as a `MediaFile` and downloaded in memory by `download`, only when it is needed.
- `close` leaves nothing open: no timers, no sockets.
- What keeps the user logged in goes in a `SecretFile` (`storage/`), and nothing of the messages in the logs. See [privacy.md](privacy.md).

## Adding one

1. A folder in `source/connectors/` with a `Service`: who it is, its settings, whether someone has logged in and how to open it. See `connectors/instagram/service.ts`.
2. Its line in `source/connectors/services.ts`: the commands find it there.
3. `source/commands/login/<service>.tsx` and `logout/<service>.tsx`: they become `ai1 login <service>` and `ai1 logout <service>`. To log in by framing a code with the phone there is `ui/components/qr-login.tsx`.
4. Tests of how it reads what the service answers, with made-up answers.

`source/demo/demo-connector.ts` is the shortest connector there is, and a good place to start reading. [telegram.md](telegram.md) and [whatsapp.md](whatsapp.md) say how the real ones work.
