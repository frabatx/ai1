# What stays private, and how

## On this computer

| What                          | Where                                            | How long                                                  |
| ----------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| Messages, names, drafts       | Memory                                           | Until the app closes                                      |
| Photos, videos, voices        | Memory                                           | Until something else takes their place, or the app closes |
| What `d` and `:download` save | Downloads folder                                 | Until you delete it                                       |
| Session                       | `<data>/instagram/<username>/session`, encrypted | Until `ai1 logout`, or until someone else logs in         |
| Pause asked by the service    | Next to the session                              | Has only a time and a number                              |
| Settings                      | `config.yaml`                                    | Has the username, no secrets                              |
| Logs                          | `<logs>/session-*.log`                           | Those older than two weeks go when the app opens          |

All of them can be read only by the user of the computer who made them.

- **Session**: AES-256-GCM, with a random key that is in the Keychain on macOS. Where there is no Keychain the key is in a file next to the data: it protects a session copied on its own, not one copied with its key. `AI1_KEY_FILE` puts it elsewhere. A key file that others can read is refused, and without its key a session can't be opened: log in again.
- **More windows**: a session removed or changed by another window is not written again by the ones still open. They take turns on each file (`storage/with-lock.ts`).
- **View-once media** is never saved, and its sender is always told.
- **Sounds and videos** go to FFmpeg through a pipe. When the index of an MP4 is at its end, `media/mp4-index.ts` moves it first in memory, so that FFmpeg needs no temporary file.
- **Desktop notifications** are off at the start: the name and the message go through the notification center of the system, which can keep them.
- **Logs** have only words of the app, times, and the class of each error with its number or a code of the system (`describeError`), never its message: that can say who and what. Of the requests, `connectors/instagram/library-logs.ts` writes the address without names, numbers and searches, and the reason of a refusal when it is one of a few known codes, such as `login_required`.
- **Settings** written by hand that make no sense never show, play or send more than the defaults: `sound: "false"`, with the quotes, is off. `ai1 config` says which ones.

## While they travel

`connectors/instagram/secure-connections.ts` checks every connection of the app, whichever library opens it:

- the server must be one of Instagram (`known-servers.ts`);
- its certificate must come from one of the public authorities that Node.js brings with it, not from one added to the computer, and must belong to Meta.

Otherwise the connection is closed before anything is sent. A redirect is never followed. The proxies in the environment (`HTTPS_PROXY`) are not used, and if Node.js itself is told to use them (`NODE_USE_ENV_PROXY`) the app does not open. So a company proxy, or an antivirus that reads encrypted traffic, makes the app stop rather than go through it. `instagram.strictConnection` turns this off for who needs that proxy and trusts it; certificates are still checked by Node.js, with those added to the computer.

GIFs are kept by Giphy: they are not loaded until `instagram.gifs` is on. What is opened in the browser with `o` follows the rules of the browser.

The settings (`s` in the list) show which servers were reached and who they belong to.

## What this can't do

- A program that runs with your user, or who controls the computer, can read the screen, the keyboard and the memory of the app.
- The service reads what you write, as with its own app. Instagram chats that are encrypted end to end are not supported.
- Each library in `package.json` can do all that the app does: that is why there are few.

## For who writes code

- Nothing of a message goes in a log, in a file or in a test. That includes names, ids and addresses of media. An error goes to the logger as it is, as the second argument: never put its message in the text.
- No telemetry, no servers other than those of the service.
- Never add something that hides from the others what the official app would show them.
