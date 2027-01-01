# Instagram

`source/connectors/instagram/` talks to Instagram as its Android app does, through `instagram-private-api` and, for what arrives live, `instagram_mqtt`. Both are changed a little by `patches/`: run `npm ci` after changing those.

| File                                                                               | What it does                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `client.ts`                                                                        | The connector: chats, messages, sending                       |
| `account.ts`, `session.ts`                                                         | Login, the session, and every request on its way out          |
| `login-view.tsx`                                                                   | The questions of the login                                    |
| `caa-login.ts`, `caa-transport.ts`                                                 | How the app logs in today                                     |
| `live-connection.ts`, `reconnect-strategy.ts`, `connection-watchdog.ts`            | What arrives on its own, and how it comes back                |
| `message-parser.ts`, `rich-media-parser.ts`, `shape.ts`                            | From the answers of Instagram to the types of `chat/types.ts` |
| `inbox-pager.ts`                                                                   | One page of the list at a time, for each folder               |
| `photo-sender.ts`                                                                  | Photos, also to view once                                     |
| `request-guard.ts`                                                                 | Counts, limits and pauses the requests                        |
| `secure-connections.ts`, `known-servers.ts`, `trusted-media.ts`, `media-server.ts` | Who may answer: see [privacy.md](privacy.md)                  |

## Login

1. `ai1 login instagram` first tries the session that is already there; `--new` skips this.
2. Otherwise it asks for username and password, which go to `InstagramAccount.login()`.
3. If Instagram wants a code (`verificationMessage`), it asks for that and gives it to `submitLoginCode()`. The code can come from the authenticator app, from a text message (`--sms`) or be a backup code.
4. The session is saved after trying it, and from then on as it changes: neither a wrong password nor a session that Instagram ends at once takes the place of a good one. If the network drops right then it is saved all the same. If it can't be saved the login has failed, and says why. There is one user at a time: the session of the one before is removed.

Instagram turned off the old address for logging in (`accounts/login`), so `caa-login.ts` does what the Android app does now, as found out by [instagrapi](https://github.com/subzeroid/instagrapi):

1. registers a device identity made here (USDID, a P-256 key);
2. asks for the context of the login (`aac`);
3. gets the nonce for the attestation;
4. announces the username (`oauth.token.fetch`);
5. sends the password, encrypted with the key of Instagram.

A good answer has the session inside. Otherwise it says which code to ask for.

These requests need `caa-transport.ts`, a small HTTP/2 client that offers TLS 1.3 like the app: to others Instagram answers with an empty 429.

When a step answers something unexpected, the logs (or `--verbose`) have the types and the number of the fields, never their content. A missing `aac` is the most common one: Instagram can put empty places before the good one, and an answer 200 alone means nothing.

## Requests

Everything sent through the library passes from `RequestGuard`:

- what the user does always goes through; what the app does on its own (`runInBackground`) stays under `instagram.backgroundLimit` in an hour;
- when Instagram asks to slow down, everything stops for 15 minutes or as long as it says, then for twice as long each time, up to 4 hours. The pause is kept on the disk, because closing the app doesn't change what Instagram remembers;
- when it asks to log in again, what the app does on its own stops until something works.

What arrives does so through a single connection that stays open, so an idle app makes no requests. While that is down, the open chat is checked every 1 to 10 minutes. It opens again after 2 seconds, then waits twice as long each time up to 2 minutes, and never gives up. `ConnectionWatchdog` closes it if it looks open but is silent for 50 seconds, or if the computer was asleep.

## Video calls

In an accepted chat, `:videocall` offers to open Instagram Direct with `o` or to show the browser video with `b`. The link uses the numeric web thread ID when available. Start or accept the call in the browser. The preview page can also display an existing call. It asks you to pick a tab or window and confirm the preview before sending pixels to AI1. Audio, device controls and hanging up stay in Instagram. Call history events do not trigger a ringing banner. See [video calls](guide.md#video-calls).

## Things to know

- Only the answers that say so count as a photo not sent. After a lost answer it may have left: trying again uses the same `upload_id`, so that Instagram can tell it is the same photo.
- View-once media has a live event of its own, `deltaNewRavenMessage`, which can come without an address.
- A like on a message arrives as an item to hide, which still has to be marked as seen.
- Requests are a folder of their own: opening one doesn't tell the sender.
- The composer inserts the selected participant's `@username`. The library sends a plain direct message so a dotted username cannot become a link preview. Separate mention notifications have not been verified.
- The photo upload receives the selected JPEG dimensions. Instagram controls what the other person receives.
