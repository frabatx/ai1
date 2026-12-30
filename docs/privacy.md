# What stays private, and how

## On this computer

| What                          | Where                                            | How long                                                  |
| ----------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| Messages, names, drafts       | Memory                                           | Until the app closes                                      |
| Photos, videos, voices        | Memory                                           | Until something else takes their place, or the app closes |
| What `d` and `:download` save | Downloads folder                                 | Until you delete it                                       |
| Session                       | `<data>/instagram/<username>/session`, encrypted | Until `ai1 logout`                                        |
| Pause asked by the service    | Next to the session                              | Has only a time and a number                              |
| Settings                      | `config.yaml`                                    | Has the username, no secrets                              |
| Logs                          | `<logs>/session-*.log`                           | Two weeks                                                 |

All of them can be read only by the user of the computer who made them.

- **Session**: AES-256-GCM, with a random key that is in the Keychain on macOS. Where there is no Keychain the key is in a file next to the data: it protects a session copied on its own, not one copied with its key. `AI1_KEY_FILE` puts it elsewhere.
- **View-once media** is never saved, and its sender is always told. While a video plays, FFmpeg may keep it in a temporary file without a name, which goes away with it.
- **Desktop notifications** are off at the start: the name and the message go through the notification center of the system, which can keep them.
- **Logs** have requests, times and reasons of the errors. Not the texts, nor what is searched, nor who the chats are with: `utils/logger.ts` takes out what is in the addresses, and `connectors/instagram/library-logs.ts` the answers.

## While they travel

`connectors/instagram/secure-connections.ts` checks every connection of the app, whichever library opens it:

- the server must be one of Instagram (`known-servers.ts`);
- its certificate must come from one of the public authorities that Node.js brings with it, not from one added to the computer, and must belong to Meta.

Otherwise the connection is closed before anything is sent. So a company proxy, or an antivirus that reads encrypted traffic, makes the app stop rather than go through it. `instagram.strictConnection` turns this off for who needs that proxy and trusts it; certificates are still checked by Node.js, with those added to the computer.

GIFs are kept by Giphy: they are not loaded until `instagram.gifs` is on. What is opened in the browser with `o` follows the rules of the browser.

The settings (`s` in the list) show which servers were reached and who they belong to.

## What this can't do

- A program that runs with your user, or who controls the computer, can read the screen, the keyboard and the memory of the app.
- The service reads what you write, as with its own app. Instagram chats that are encrypted end to end are not supported.
- Each library in `package.json` can do all that the app does: that is why there are few.

## For who writes code

- Nothing of a message goes in a log, in an error that ends in a log, in a file or in a test. That includes names, ids and addresses of media.
- No telemetry, no servers other than those of the service.
- Never add something that hides from the others what the official app would show them.
