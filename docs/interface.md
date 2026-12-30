# How the screen behaves

The app stays open all day in a terminal window, so it shows as many chats and messages as it can, sends few requests, and never does by mistake something that other people can see.

`ChatView` holds the state and the keys. The list and the conversation are never on screen together: both have one row at the top, one or two at the bottom, and everything else is for the content. In a window of 24 rows, that is 21 chats or 20 messages.

```
[1 Primary 3]   2 General ?   3 Requests ?            1-21 of 40+   Live
>*  alice          Are you coming tonight?                         13:14
  m bob            You  See you tomorrow                             Mon
    carol          Draft  I was thinking                           22/12
...
Enter open   Tab folder   / chats   @ people   u mark read        q quit
```

```
alice                                                  bob +2   Live
  Today
    alice        ▄▄▄▄ [1] Photo                                    12:54
                 ▄▄▄▄
    You          Nice!                                       Seen  12:59
> Message
Enter send   Tab messages   : commands   ^V photo              Esc inbox
```

- **First row**: the folders, or the name of the open chat; then what arrived in the other chats, which stays there until they are opened, and the state of the connection.
- **Rows of the list**: `>` selected, `*` new messages, `m` muted. The number of new messages of a folder is known only after loading it; before that there is a `?`.
- **Messages**: the name of the sender is written once for messages close to each other, and the day once per day. Small thumbnails take two rows, and are hidden in narrow windows. The number in brackets is the one for `:view` and never changes while the chat is open.
- **Last row**: the keys that work at that moment, or for a few seconds the result of the last action.

## Behavior

### The right chat

- Every time a chat is opened a counter changes. Answers that arrive with an old counter are discarded, so a slow chat never shows up in the one opened after it.
- The selection follows the chat, not its row: a new message reorders the list without changing what `Enter` opens.
- One value, `mode`, says what is in front of the rest: only that gets the keys.
- Several keys can arrive before the next render. The handlers read the selection from a ref, so `↓` and `Enter` work also when they come together.
- Search results belong to the text they were searched for. `Enter` does nothing until the results for the current text are on screen.

### Seen

`useSeenMarker` marks a chat as seen only when all of these are true for half a second:

- the terminal window has the focus (`useWindowFocus`, which asks the terminal to report it; terminals that don't are treated as focused);
- the chat is open and nothing covers it;
- its latest message is on screen, and the others did something that is not marked yet;
- the chat is not a request to accept.

A like leaves the chat to read too, without being a message: `getMessages` and the `activity` event give it apart, and marking it is what takes the chat away from those to read. A like that arrives in another chat updates the list without a notice. Marking an item marks also all that came before it: a message that the app knows of and the chat does not show stops the receipt right before it.

The list, the pages of messages and the live connection tell the same things at different times, and each of them can be late. `Inbox` puts them together outside of React, for all the folders and for the chats found by searching, and the screen only copies it with `showInbox`. Inside it, `ReadState` knows which chats are to read and because of what:

- every request and every event takes a number from a counter (`now()`), so that an answer never cancels what arrived after it was asked for, nor a newer answer;
- the list tells only the last thing of a chat, and after an interruption something can be missing before what comes live. In both cases nothing is marked until a page of messages asked for later is on screen;
- a message that is no longer in the page a minute later was taken back, and holds the others no more, unless the page is an old one, without what came after it either;
- for a minute after something was marked or received, an answer that says the opposite is taken as old;
- a receipt goes out once for each item, even when `u` and the open chat ask for it together, and is tried again if the connection was down. What arrives before it is answered stays to read.

`u` in the list marks the selected chat as read, which the others can see, or as unread. The help line says which of the two, and if something changes right before the key is pressed nothing is marked.

### Texts are not lost

- What is written in a chat stays there as a draft until the app is closed.
- A message is shown at once as `Sending`. If it can't be sent it goes back to the composer of its own chat, even if another one is open.
- Commands that could not be done also go back to the composer.

### Without a connection

The errors of the network are told in the same words, whichever library they come from (`utils/error-text.ts`). A chat or a list that could not be loaded or refreshed for this reason is tried again by `useRetry`, one attempt at a time, and so is a live connection that could not be opened. For any other reason the attempts stop, the screen says why and waits for the user. Requests that never left the computer don't count towards the hourly limit.

When the live connection drops, the connector says why in plain words and the screen shows each reason once for each interruption, then `Connected again`.

### Photos to send

A pasted photo stays above the composer until it is sent, one for each chat. `Tab` changes how long it can be seen, `Esc` removes it before anything else, `Enter` sends it and then the text. A photo that takes the place of another keeps its choice, and the old one goes away at once, so that it cannot be sent by mistake. `Esc`, or leaving the chat, also stops a photo still being prepared. A text with the path of another photo is refused while one is attached, because that one would stay in the chat. If sending fails, the photo and the text are still there, and trying again sends the same `Photo`, so that the service can tell that it is not another one. Only a clear refusal counts as not sent: after a lost answer the photo says that it may have been sent. If one sent as view once comes back as a normal photo, the app says so.

### Voice messages

- They play where they are, with nothing covering the chat. `createVoicePlayer` (`media/voice-player.ts`) is outside of React and of the open chat: it holds the only voice message being listened to, which goes on while the user writes, changes chat or opens the settings, and stops when the app is left. Opening a video pauses it.
- `VoiceBar` takes one row under the header, in the list and in every chat, for as long as there is something to listen to. When it comes and goes the messages stay where they are on the screen: it covers the first row (`rowsAbove` of `ScrollView`). In a window so low that no message is left on screen, nothing is marked as seen. Its keys all need `Ctrl`, because they have to work while writing; where the row is not on screen they do nothing.
- The wave comes with the message; without it the bars are all the same and still show how much was heard.
- The position is what ffmpeg says it has played, five times per second. The screen is drawn again only when the time or the wave change, and React updates only the row and that message: `useVoicePlayback` lets each component choose what it wants to know.
- Pausing, skipping and changing the speed start ffmpeg again from the same point. The sound stays in memory until another voice message plays or the row is closed, so it is downloaded only once.
- At the end, or skipping past it, the next message of the chat starts if it is a voice message of the same person. With a text or someone else in between it stops. `useVoicePlayer` keeps the messages of the chat it is in after it is left, so what arrives there later, or is taken back, counts only once the chat is opened again.

### Requests and view-once media

- Nothing can be sent to who wrote a request until it is accepted with `:accept`. The messages of a chat can tell that it is one (`isRequest` of `MessagePage`) when the list did not.
- View-once media asks for a confirmation with `o`, so pressing `Enter` twice doesn't open it: the question stays there, with the key to press. The app first downloads all of it in memory and checks that this terminal can show it, asking for the message once more if its address is missing or has expired, and only then tells the sender (`chat/view-once.ts`). If it can't be shown, the screen and the logs say why; if it turns out to be something else, such as a video instead of a photo, it asks again. Leaving meanwhile stops everything, and the sender is not told.
- What was opened here stays opened while the app is on, even if the service still gives it as new for a while.
- When the live connection says too little about something new (`incomplete`), `useIncompleteNews` loads the chat, or the list, again, after what is already loading; if it fails it tries a few more times, waiting longer each time.
- One sent from here is in the chat at once, and the one of the service takes its place when it comes.

### Navigation

- `Tab` moves from the composer to the messages, where single keys work on the selected one: `r` reply, `a` react, `d` download, `Enter` open, `:` command. `i`, `Tab` or `Esc` go back to the composer.
- With `chat.vimKeys`, `Esc` goes from the composer to the messages and from there to the list, after removing a photo or a reply not sent yet. A key pressed right after `Esc` reaches the app together with it, as if with `Alt`: it counts as `Esc` and then that key, and is never typed. In both cases an `Enter` that comes together with `Esc` doesn't send, whatever is between the two: `useEscapeLock` ignores the keys until what `Esc` did is on screen, and `useEscapeSequences` recognizes those that Ink gives as if pressed on their own. It holds each `Enter` for 25 ms: if a paste or an unknown sequence comes within that time, before or after, the `Enter` counts for nothing.
- Pasted text goes only where something can be written: elsewhere it is ignored, so that its letters don't act as keys.
- `Enter` on a message that can't be opened goes back to the composer and keeps it selected, for commands such as `:react`.
- `Esc` goes back one step, and in the list it does nothing: it is easy to press it twice. Only `q` closes the app.
- Closing what covers the chat (settings, photos, videos) goes back to the same row and the same point of the conversation.

### Commands

`:` at the start of a text is a command (`chat/chat-commands.ts`). A handler returns a text to show, nothing, or `{notDone: reason}`: then the command goes back to the composer so that it can be corrected, and the reason is shown. In a request not accepted yet only those with `isQuiet` work, and so while the chat is loading: the ones that the other person would notice must leave it out.

`:` and `#` open the suggestions for commands and paths, chosen with the arrows and `Tab` or `Enter`. A complete command is sent by `Enter` at once.

Before a text is sent, `chat/preprocess.ts` looks for `#path` in it. A photo is sent on its own, before the rest of the text; more than one, or other files, are refused before anything leaves. If the photo can't be sent nothing else is, and the text goes back to the composer as it was written. If only the photo was sent, what is left goes back, and trying again sends it as it is: until it is changed, no path in it counts. A text that is only the path of a file, as when a file is dropped on the terminal, counts as `#path`.

### Mouse

Ink knows nothing about the mouse. `MouseProvider` asks the terminal for its events and gives them to who called `useMouse`, by priority: a handler that returns `true` keeps the event for itself. Each component works out on its own what was clicked: `measureAbsoluteLayout` says where it is on the screen, and `findChildAtPosition` which of its children is under a point (`ui/hooks/layout.ts`). The positions come from the terminal starting from 1, and the layout starts from 0.

## Components

| Component or hook                         | What it does                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| `ChatView`                                | Holds the state, talks to the connector and decides what is on screen                |
| `QrCode`                                  | A code to log in with the phone                                                      |
| `VoiceBar`, `VoiceNote`                   | The voice message being listened to, and each of them in a conversation              |
| `ChatHeader`, `KeyHelp`                   | First and last row                                                                   |
| `ThreadList`                              | Draws only the visible rows; `onPositionChange` lets `ChatView` restore the position |
| `ScrollView`                              | Draws all its content and shows a part of it by means of negative margins            |
| `MessageList`                             | Days, senders, messages and thumbnails                                               |
| `InputBox`, `TextInput`                   | Composer with suggestions for commands and paths                                     |
| `ViewOncePrompt`, `ReactionPicker`        | Take the place of the composer and have their own keys                               |
| `useChatSearch`                           | Searches while typing and discards late answers                                      |
| `usePhotoDraft`                           | Keeps the pasted photo of each chat, its viewing option and the state of its sending |
| `useMediaOpener`                          | Opens photos, videos and reels, with the confirmation for view-once media            |
| `useVoicePlayer`, `useVoicePlayback`      | See [Voice messages](#voice-messages)                                                |
| `useSeenMarker`, `useWindowFocus`         | See [Seen](#seen)                                                                    |
| `useEscapeSequences`                      | See [Navigation](#navigation), with `useEscapeLock`                                  |
| `useConnection`, `useCatchUp`, `useRetry` | See [Without a connection](#without-a-connection)                                    |
| `useIncompleteNews`                       | See [Requests and view-once media](#requests-and-view-once-media)                    |
| `Inbox`, `ReadState`                      | Not components: what the screen copies, see [Seen](#seen)                            |

### ScrollView

- `useBoxMetrics` from Ink measures the content when it changes. Nothing is polled, so an idle chat uses almost no CPU.
- At the end it follows new messages; elsewhere it stays where it is and the header says `New below`.
- When older messages are added at the start (`firstChildKey` changes) the offset grows by the same number of rows, so what is being read doesn't move.
- `onScrollToStart` loads older messages.
- The methods `scrollTo`, `scrollToEnd`, `scrollToChild` and `getLastVisibleChild` are available through a ref.

## Performance

- A list redraws only its visible rows.
- Requests are made only when needed: one page of chats at the start (more only to fill the screen), a folder when it is opened, older messages when scrolling to the top.
- New messages arrive through the realtime connection. After an interruption the open chat is caught up with its latest page.
