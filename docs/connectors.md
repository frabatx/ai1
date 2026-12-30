# Connectors

A connector is what stands between the screen and a messaging service. The screen knows only the type `Connector` (`source/chat/connector.ts`): it never asks which service it is talking to, and never looks inside what the connector gives it to keep, such as a `ref` or a `cursor`.

```mermaid
graph LR
    UI["ui: the screen"] --> C["chat: Connector, Inbox, commands"]
    I["connectors/instagram"] -. is a .-> C
    D["demo: made-up chats"] -. is a .-> C
    T["connectors/telegram, one day"] -. is a .-> C
```

## What to give

- **Who it is**: `getService` gives its name, two letters for the rows of the list and its colours, which go around what people share.
- **Data** in the neutral types of `chat/types.ts`: `Thread`, `Message`, `MediaFile` and the others. The ids are the ones of the service.
- **Events** for what arrives on its own: `message`, `reaction`, `seen`, `activity` for something to read that is not a message, `change` for a message that is no longer as it was, `removal` for those taken back, `thread` for a chat read, muted or moved on another device, `incomplete` when something came but not whole, `status` and `problem` about the connection.
- **Folders**, at least one. The one with `isRequests` has the chats of who waits to be accepted: nothing leaves for them before.
- **Settings and report**: what can be changed only for that service, with keys such as `telegram.something`, and the lines about how it is doing.

## What to respect

- `getThreads` and `getMessages` say how many to get (`limit`): that many come, if there are, and all together. If the service gives fewer at a time, the connector asks again before answering, so that the list does not grow under the eyes of the user.
- `sendMedia` sends up to `maxMediaTogether` photos and videos, and the screen makes more messages of the others. More than 1 only if they all arrive or none does: whoever tries again must not send some of them twice. For that they also keep the same `sendingId`.
- An error has a message for people, in plain words: the screen shows it as it is. `utils/error-text.ts` says whether the network is the reason, and then the screen tries again on its own.
- If something may have been sent without anyone saying so, throw `UncertainSendError` (`chat/send-problem.ts`): the screen says to check the chat before trying again.
- Work that the user did not ask for comes through `runInBackground`, where the connector can limit it. While nothing happens there must be no requests.
- `markAsSeen` and `markAsOpened` are the only ways to tell the others that something was read. A connector never does it on its own.
- Media is given as a `MediaFile` and downloaded in memory by `download`, only when it is needed.
- `close` leaves nothing open: no timers, no sockets.
- What keeps the user logged in goes in a `SecretFile` (`storage/`), and nothing of the messages in the logs. See [privacy.md](privacy.md).

## Adding one

1. A folder in `source/connectors/` with a `Service`: who it is, its settings, whether someone has logged in and how to open it. See `connectors/instagram/service.ts`.
2. Its line in `source/connectors/services.ts`: the commands find it there.
3. `source/commands/login/<service>.tsx` and `logout/<service>.tsx`: they become `ai1 login <service>` and `ai1 logout <service>`. To log in by framing a code with the phone there is `ui/components/qr-code.tsx`.
4. Tests of how it reads what the service answers, with made-up answers.

`source/demo/demo-connector.ts` is the shortest connector there is, and a good place to start reading.
