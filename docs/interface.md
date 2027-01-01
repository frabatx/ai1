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

With more than one service the first number has the chats of all of them together, and each of the others a service with its folders. The two letters say where a chat is:

```
[1 All 3]   2 IG 1    3 TG 2                          1-21 of 60+   Live
>*  IG alice          Are you coming tonight?                      13:14
 *  TG Book club      dave  I like it                              13:02
```

```
 1 All 3    2 Instagram [Primary 1] General ?  Requests ?    3 TG 2
```

- **First row** shows the folders or the open chat, alerts from other chats and the connection status. An alert counts new messages still unread. Opening or muting the chat clears its alert. Reading elsewhere or withdrawing a message removes it from the count. Groups show `Group · title`. When the chat is unknown, the label is `New chat` until its title arrives. The sender alone cannot identify the chat. With more services, `Live` means all are connected.
- **Rows of the list**: `>` selected, `*` unread, `m` muted. These symbols also appear in the first section of `h` and `:help`. The number of new messages of a folder is known only after loading it; before that there is a `?`.
- **Messages**: the name of the sender is written once for messages close to each other, and the day once per day. Photos, stickers, videos, posts, reels and stories have a thin frame (`PixelFrame`) in the colours of their service. The frame follows the proportions of the loaded thumbnail and leaves room for the label, time and composer. Medium previews fit within 34 columns and 12 rows, large ones within 40 columns and 16 rows. Small thumbnails have no frame. Narrow windows show only the description. Kitty and iTerm2 receive the same dimensions in terminal cells as the inside of the frame, so zooming keeps the picture within the border. The number in brackets is the one for `:view` and never changes while the chat is open.
- **Last row**: the keys that work at that moment, or for a few seconds the result of the last action.

## Video calls

`:videocall` pauses voice playback and opens a full-screen confirmation for the current conversation. The connector supplies the action. Press `c` for a native call, `o` to open a conversation or `b` to mirror a browser tab or window. Neither Enter nor a repeated confirmation can start a second call.

The hub keeps pending incoming calls until they expire or are withdrawn. A banner leaves the composer active. `Ctrl+Y` opens controls for that specific call. Press `a` for audio only or `v` for video when offered. Press `d` to decline or `Esc` to dismiss locally. If the caller hangs up before you answer, the options close automatically.

The screen owns an abort signal. Cancelling, hanging up, losing the connection or leaving the screen releases the devices. During a call `m` toggles mute and `Esc` hangs up. Remote video is fitted to the terminal after rotation. Kitty draws RGB frames and other terminals use coloured half blocks. The display skips frames when the terminal is slow.

## Behavior

### The right chat

- Every time a chat is opened a counter changes. Answers that arrive with an old counter are discarded, so a slow chat never shows up in the one opened after it.
- The selection follows the chat, not its row: a new message reorders the list without changing what `Enter` opens.
- One value, `mode`, says what is in front of the rest: only that gets the keys.
- Several keys can arrive before the next render. The handlers read the selection from a ref, so `↓` and `Enter` work also when they come together.
- Search results belong to the text they were searched for. `Enter` does nothing until the results for the current text are on screen.

### Chats in memory

The messages of the chats opened so far stay in `History`, outside of React, and what comes live goes there too, whichever chat is open. So a chat opened again shows its last messages (`chat.messagesAtOnce`) without asking for them, and the older ones come back while scrolling, first from memory and then from the service. The 50 chats opened last are kept; one with more than 500 messages is let go when it is left, and starts again from its latest page.

AI1 reloads the chat after an interruption, after an event that did not say everything (`incomplete`), when the list reports something newer, or half an hour after the last load. Some changes arrive only on refresh and photo addresses expire. Meanwhile what is there can be read. If more than a page is missing, the chat starts again from the latest one to avoid joining two separate stretches of history. A service can still omit a message from both the live updates and the page. A live message received after an interruption or just before an `incomplete` event (`loose`) cannot establish what arrived earlier.

A partial latest page (`isIncomplete`) adds what did arrive, keeps the messages already shown and sets `Sync delayed` in the header. Pending checks use the same header status and leave the keyboard hints visible. Automatic read receipts wait for a complete page. The chat is checked again when it is opened, if the connection returns or when a late answer is announced.

If a whole page was taken back, the app follows its cursor for up to three pages in a row. This also applies to the first page, when there is nothing to scroll yet.

A page can be on its way while something in it is corrected or taken back. `History.edit` keeps those changes and makes them again on the page when it comes, and `Inbox` does the same for the last message in the list, so a late answer never undoes what the screen already showed.

The first time, the list appears when all its chats are there (`chat.chatsAtOnce`): until then there is only `StartScreen`.

### Seen

By default, `useSeenMarker` marks a chat as seen when all of these stay true for half a second:

- the terminal window has the focus (`useWindowFocus`, which asks the terminal to report it; terminals that don't are treated as focused);
- the chat is open and nothing covers it;
- its latest message is on screen, and the others did something that is not marked yet;
- the chat is not a request to accept.

WhatsApp enables `readOnReply`. If these conditions hold when the user sends a reply, confirmation of the send can finish that read even after `Esc` cancels the timer. The receipt is limited to the messages eligible at submission. A new gap or a later manual unread mark blocks this shortcut. If the page was incomplete, a confirmed reply can retry the check once per visit while the chat stays open. Messages returned by the check still need to appear on screen for the usual half second.

A like leaves the chat to read too, without being a message: `getMessages` and the `activity` event give it apart, and marking it is what takes the chat away from those to read. A like that arrives in another chat updates the list without a notice. Marking an item marks also all that came before it: a message that the app knows of and the chat does not show stops the receipt right before it.

The list, the pages of messages and the live connection tell the same things at different times, and each of them can be late. `Inbox` puts them together outside of React, for all the folders and for the chats found by searching. The screen reads it while drawing, and `showChanges` draws it again after each change. Inside it, `ReadState` knows which chats are to read and because of what:

- every request and every event takes a number from a counter (`now()`), so that an answer never cancels what arrived after it was asked for, nor a newer answer;
- the list tells only the last thing of a chat, and after an interruption, or an `incomplete` event, something can be missing before what comes live. In both cases nothing is marked until a page of messages asked for later is on screen. A live copy of what the list told first can still have messages missing before it. If that page lacks what was already here when it was asked for, it is an old one, and another is needed;
- the chat list can show a reply sent here before the outbox gets its id. Once the id matches, that preview no longer delays reading the incoming messages on screen. Previews from other devices still need a history check. An outgoing preview reporting the same unread messages does not add another unread mark while a receipt is on its way. A list requested before the receipt completed cannot restore that mark on a confirmed local reply. Explicit unread marks still count.
- a message that is no longer in the page a minute later was taken back, and holds the others no more, unless the page is an old one, without what came after it either;
- for a minute after something was marked or received, an answer that says the opposite is taken as old;
- a receipt goes out once for each item, even when `u` and the open chat ask for it together, and is tried again if the connection was down. What arrives before it is answered stays to read.

`u` in the list marks the selected chat as read, which the others can see, or as unread. The help line says which of the two, and if something changes right before the key is pressed nothing is marked.

### More than one service

`Hub` makes all the open services look like one: see [connectors.md](connectors.md). `getTabs` says what each number opens, and `joinFolders` makes one list of the first folder of every service:

- The chats are by the time of the last message. A busy service gets less far back with the same number of chats: what is older than its last one stays hidden until its next page is here, or those chats would come up in the middle of the list.
- There is one copy of each folder, whichever number shows it: a service opened after the list with all of them asks for nothing.
- What goes wrong with a service stays there. If its chats don't come, those of the others are shown after a few seconds; if its connection drops, only its chats are caught up later; if it can't be opened at all, the app says why and opens the others.
- A search looks in the service on screen, or in all of them.

### Texts are not lost

- What is written in a chat stays there as a draft until the app is closed, with the message it answers.
- A message is shown at once as `Sending`. If it can't be sent it goes back to the composer of its own chat, even if another one is open.
- What comes back is still one message, with its photos and what it answers, and `Drafts` (`chat/drafts.ts`) never mixes it with others. If something else is being written, or gets ready, it waits: a row above the composer says how many there are, and `Enter` with nothing written brings back the first.
- Sent again as it is, a text keeps its `sendingId`, so a service that can tell takes it only once. As soon as a key changes it, or what it answers, it is another message, even if the words end up the same. It is also only words from then on: the path of a photo in it no longer counts.
- If the service may have received a text or a photo, the warning stays with it when it comes back. Check the chat before trying again.
- When a chat found by searching for someone already has a draft, it waits its turn while the user finishes what they started typing during the search.
- Commands that could not be done also go back to the composer.

### Without a connection

A service can have its live connection open while the list fails to load. Its label changes to `Sync delayed` and the error tells the user what to retry. Pressing `r` in the list requests reconnection before reloading. A partial list keeps earlier chats and shows a warning. A late failure from a request made before a successful refresh cannot replace that success.

When a connection comes back, the open chat gets a fresh check even if loading the list fails. The user can also type `:check` in the chat. Automatic read receipts pause during this check and while a page is incomplete.

For services that opt in, `useHistoryChecks` checks one recent conversation at a time while connected. Closed chats stay closed. In a conversation at least 60 columns wide, the header shows the last successful history check in local time when there are no higher-priority notices. A pending or incomplete check hides that time. The time stays in memory with the conversation.

The errors of the network are told in the same words, whichever library they come from (`utils/error-text.ts`). A chat or a list that could not be loaded or refreshed for this reason is tried again by `useRetry`, one attempt at a time, and so is a live connection that could not be opened. For any other reason the attempts stop, the screen says why and waits for the user. Requests that never left the computer don't count towards the hourly limit.

When the live connection drops, the connector says why in plain words and the screen shows each reason once for each interruption, then `Connected again`.

### Mentions

The composer looks up people in the open chat when the user types `@` at a word boundary. It stores a selection as a user id and a UTF-16 range in the draft. Changing text before the tag moves the range. Editing the tag drops it. Pasting plain text never selects a person. Removing attachment paths, expanding emoji names and stripping a reply command all preserve selected ranges. Failed sends keep them with the draft.

### Emoji in messages

The composer previews standalone emoticons such as `<3`, `:-)` and `:D`. The preview keeps the offsets in the original draft for mentions, cursor movement and mouse clicks. The sender expands them before delivery. Older messages, previews and replies use the same local translation for display only. Text inside backticks keeps its emoticons.

The composer suggests emoji after a colon and two characters at a word boundary. Commands have priority at the start of the message. Suggestions can include near matches, but only a complete known name between colons expands on send. The outbox uses the same Unicode text for the pending message and for the service. `chat.emoji` changes the rendering of chat text and the suggestions. A copy always uses the original text.

### Sticker previews

A sticker uses the photo frame and the `chat.previews` setting. The first picture is the preview. `Enter` opens the best available version. `:download` saves the received file, which can be a still if that is all the service provided. When a preview fails, the label and any caption stay visible.

FFmpeg converts WebP to PNG for display, keeping transparent pixels. Animated WebP needs an FFmpeg build with the `webp_anim` demuxer. One decoder runs at a time, with a five-second timeout and limits of 4 MiB and 2048 pixels per side. Closing the preview stops it.

### Photos to send

`Ctrl+G` prepares all attached photos again from their in-memory sources. The draft keeps its current set until the entire replacement is ready. This preserves order, videos and the chosen lifetime. An uncertain send locks both quality and lifetime. Explicit `:upload --full` also selects full resolution. Inline paths follow the attached photos or use Standard when no photos are attached.

`useAttachments` prepares what waits above the composer, which is part of the draft of each chat: photos and videos that were pasted, dropped on the terminal or copied in the Finder. `Tab` changes how long the other person can see them, the same for all; `Backspace` on an empty composer takes away the last one, and `Esc` all of them, before it does anything else. `Esc`, or leaving the chat, also stops what is still being prepared. Checking the paths of dropped files is part of the preparation. Both a text and a `:reply` wait for the user to press `Enter` when the files are ready. If one of them can't be seen for the time that was chosen, it is not attached.

`Enter` gives everything to `useOutbox`, and the composer is free at once: photos and videos first, then the text, each already in the chat as `Sending`. What is written meanwhile leaves later, in the same order: the place in the queue is taken when `Enter` is pressed, also by what still has to be prepared, and kept until what was before it is over. The outbox makes as many messages as needed, each with at most `maxMediaTogether` of the connector. If something fails, only what did not leave comes back, with its text. Trying again sends the same `Photo`, so that the service can tell that it is not another one. Only a clear refusal counts as not sent: after a lost answer the screen says that it may have been sent, and until it is clear those photos can only be sent again as they are, or taken away with `Esc`. Neither the time nor what goes with them can change, or the app would tell of a photo what is only true of another one. What was refused can change, and then it gets another `sendingId`. If something sent as view once comes back as a normal photo, the app says so. Quitting while something is leaving takes the same key twice.

A big photo takes a second or two to prepare, so it is done on a thread of its own (`media/photo-worker.ts`), together with a small copy for the screen.

### Voice messages

- They play where they are, with nothing covering the chat. `createVoicePlayer` (`media/voice-player.ts`) is outside of React and of the open chat: it holds the only voice message being listened to, which goes on while the user writes, changes chat or opens the settings, and stops when the app is left. Opening a video pauses it.
- `VoiceBar` takes one row under the header, in the list and in every chat, for as long as there is something to listen to. When it comes and goes the messages stay where they are on the screen: it covers the first row (`rowsAbove` of `ScrollView`). In a window so low that no message is left on screen, nothing is marked as seen. Its keys all need `Ctrl`, because they have to work while writing; where the row is not on screen they do nothing.
- The wave comes with the message; without it the bars are all the same and still show how much was heard.
- The position is what ffmpeg says it has played, five times per second. The screen is drawn again only when the time or the wave change, and React updates only the row and that message: `useVoicePlayback` lets each component choose what it wants to know.
- Pausing, skipping and changing the speed start ffmpeg again from the same point. The sound stays in memory until another voice message plays or the row is closed, so it is downloaded only once.
- If whoever sent it can see that it was heard (`isUnheard`), they are told when the sound starts, once.
- At the end, or skipping past it, the next message of the chat starts if it is a voice message of the same person. With a text or someone else in between it stops. `useVoicePlayer` keeps the messages of the chat it is in after it is left, so what arrives there later, or is taken back, counts only once the chat is opened again.

### Requests and view-once media

- Nothing can be sent to who wrote a request until it is accepted with `:accept`. The messages of a chat can tell that it is one (`isRequest` of `MessagePage`) when the list did not.
- View-once media asks for a confirmation with `o`, so pressing `Enter` twice doesn't open it: the question stays there, with the key to press. The app first downloads all of it in memory and checks that this terminal can show it, asking for the message once more if its address is missing or has expired, and only then tells the sender (`chat/view-once.ts`). If it can't be shown, the screen and the logs say why; if it turns out to be something else, such as a video instead of a photo, it asks again. Leaving meanwhile stops everything, and the sender is not told.
- Right before telling the sender the message is read again: if it was opened on the phone or taken back meanwhile, nobody is told and nothing is shown. The question goes away on its own for the same reasons.
- What was opened here stays opened while the app is on, even if the service still gives it as new for a while. When a new page replaces the old conversation, an opened photo in both keeps that state. A later copy without a time limit cannot make it available to save.
- When the live connection says too little about something new (`incomplete`), `useIncompleteNews` loads the chat, or the list, again, after what is already loading and unless `useCatchUp` has just done it; if it fails it tries a few more times, waiting longer each time.
- One sent from here is in the chat at once, and the one of the service takes its place when it comes.

### Typing indicators

`useTyping` holds at most 100 active senders in memory, keyed by service-qualified chat ID and local sender ID. The chat list temporarily replaces the preview with the indicator. The header of the open conversation shows it alongside the title. A stop, an incoming message from the same person, a disconnect or six seconds without an update clears it. These events leave the chat order, drafts, notifications, unread counts and read receipts alone.

`useComposerTyping` subscribes to the open chat once it is ready, including on a cached visit or after reconnecting. `TypingSession` starts on an edit to a message or the text of a `:reply`. A restored draft or a local command stays quiet. While the user keeps editing, the next edit after three seconds renews the signal. Four seconds of inactivity, submitting, clearing the text, losing focus or leaving the composer stops it. A late answer cannot turn the hint back on in another chat.

The header reserves space for incoming typing and the user's own `You are typing...` beside the chat title. The latter appears after the connector reports sending the signal. There is no confirmation from the other person's screen.

### Navigation

- `h` opens `HelpView` from the list, message selection or visual mode. In the composer, `:help` opens it even in a pending request. It takes over the keyboard and suspends the chat's automatic read receipts while visible. Command descriptions come from `chatCommands`. The table wraps both columns to the terminal width and scrolls by line, page or section.

- `Tab` moves from the composer to the messages, where single keys work on the selected one: `r` reply, `a` react, `d` download, `Enter` open, `:` command. `i`, `Tab` or `Esc` go back to the composer.
- `v` starts a visual selection. Its ends are message IDs and line numbers within the text, so wrapping and loading older messages leave the selection in place. `j` and `k` move by line, `o` swaps ends and `y` copies in reading order. Without a range `y` copies the selected message. The selection skips messages without a visible text body. A missing endpoint cancels the selection. A clipboard failure leaves it ready for another try.
- In visual mode `Esc` and `v` cancel and the keys for opening, replying, downloading and reacting do nothing. The draft stays in place.
- With `chat.vimKeys`, `Esc` goes from the composer to the messages and from there to the list, after removing the photos or a reply not sent yet. A key pressed right after `Esc` reaches the app together with it, as if with `Alt`: it counts as `Esc` and then that key, and is never typed. In both cases an `Enter` that comes together with `Esc` doesn't send, whatever is between the two: `useEscapeLock` ignores the keys until what `Esc` did is on screen, and `useEscapeSequences` recognizes those that Ink gives as if pressed on their own. It holds each `Enter` for 25 ms: if a paste or an unknown sequence comes within that time, before or after, the `Enter` counts for nothing.
- Pasted text goes only where something can be written: elsewhere it is ignored, so that its letters don't act as keys.
- `Enter` on a message that can't be opened goes back to the composer and keeps it selected, for commands such as `:react`.
- `Esc` goes back one step, and in the list it does nothing: it is easy to press it twice. Only `q` closes the app.
- Closing what covers the chat (settings, photos, videos) goes back to the same row and the same point of the conversation.

### Commands

A single `:` at the start of a text, unless it starts a complete emoji name or emoticon, introduces a command (`chat/chat-commands.ts`). A handler returns a text to show, nothing, or `{notDone: reason}`: then the command goes back to the composer so that it can be corrected, and the reason is shown. In a request not accepted yet only those with `isQuiet` work, and so while the chat is loading: the ones that the other person would notice must leave it out.

`:` and `#` open the suggestions for commands and paths, chosen with the arrows and `Tab` or `Enter`. A complete command is sent by `Enter` at once.

Before a text is sent, `chat/preprocess.ts` looks for `#path` in it. Those photos and videos go with the ones that are attached, before the rest of the text; other files are refused before anything leaves. If nothing could be sent the text goes back to the composer as it was written. If only a part was, what is left goes back, and trying again sends it as it is: until it is changed, no path in it counts. A text made only of the paths of some files, as when they are dropped on the terminal, attaches them.

### Mouse

Ink knows nothing about the mouse. `MouseProvider` asks the terminal for its events and gives them to who called `useMouse`, by priority: a handler that returns `true` keeps the event for itself. Each component works out on its own what was clicked: `measureAbsoluteLayout` says where it is on the screen, and `findChildAtPosition` which of its children is under a point (`ui/hooks/layout.ts`). The positions come from the terminal starting from 1, and the layout starts from 0.

## Components

| Component or hook                          | What it does                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `ChatView`                                 | Puts together the hooks below, decides what is on screen and who gets the keys                   |
| `StartScreen`, `Loader`                    | What there is while the chats, or the messages, load                                             |
| `MediaPreview`, `PixelFrame`               | A photo, video or post in a conversation, and its frame                                          |
| `QrCode`                                   | A code to log in with the phone                                                                  |
| `ServiceBadge`                             | The two letters of a service                                                                     |
| `VoiceBar`, `VoiceNote`                    | The voice message being listened to, and each of them in a conversation                          |
| `ChatHeader`, `KeyHelp`                    | First and last row                                                                               |
| `ThreadList`                               | Draws only the visible rows; `onPositionChange` lets `ChatView` restore the position             |
| `ScrollView`                               | Draws all its content and shows a part of it by means of negative margins                        |
| `MessageList`                              | Days, senders, messages and thumbnails                                                           |
| `InputBox`, `TextInput`                    | Composer with suggestions for commands and paths                                                 |
| `ViewOncePrompt`, `ReactionPicker`         | Take the place of the composer and have their own keys                                           |
| `useChatSearch`                            | Searches while typing and discards late answers                                                  |
| `useThreadList`, `useOpenChat`             | The list on screen and the open chat: loading, trying again, older ones                          |
| `useAttachments`, `useOutbox`              | See [Photos to send](#photos-to-send)                                                            |
| `useLiveEvents`                            | Puts what comes live in `Inbox` and `History`                                                    |
| `useMediaOpener`                           | Opens photos, videos and reels, with the confirmation for view-once media                        |
| `useVoicePlayer`, `useVoicePlayback`       | See [Voice messages](#voice-messages)                                                            |
| `useSeenMarker`, `useWindowFocus`          | See [Seen](#seen)                                                                                |
| `useEscapeSequences`                       | See [Navigation](#navigation), with `useEscapeLock`                                              |
| `useConnections`, `useCatchUp`, `useRetry` | See [Without a connection](#without-a-connection)                                                |
| `useIncompleteNews`                        | See [Requests and view-once media](#requests-and-view-once-media)                                |
| `Inbox`, `ReadState`, `History`            | Not components: what the screen shows, see [Chats in memory](#chats-in-memory) and [Seen](#seen) |

### ScrollView

- `useBoxMetrics` from Ink measures the content when it changes. Nothing is polled, so an idle chat uses almost no CPU.
- At the end it follows new messages; elsewhere it stays where it is and the header says `New below`.
- When older messages are added at the start (`firstChildKey` changes) the offset grows by the same number of rows, so what is being read doesn't move.
- `onScrollToStart` loads older messages.
- The methods `scrollTo`, `scrollToEnd`, `scrollToChild` and `getLastVisibleChild` are available through a ref.

## Performance

- A list redraws only its visible rows.
- Requests are made only when needed: one page of chats for each service at the start (more only to fill the screen), a folder when it is opened, older messages when scrolling to the top.
- New messages arrive through the realtime connection. After an interruption the open chat is caught up with its latest page.
