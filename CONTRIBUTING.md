# Contributing

Bugs and ideas are welcome in the [issues](https://github.com/frabatx/ai1/issues). For anything bigger than a fix, open an issue before writing it.

Never put in an issue, a commit or a test what belongs to someone: messages, usernames, tokens, answers of a service. The logs don't have them on purpose, but read what you attach.

Not accepted: bots, mass messages, collecting data, hiding from the others what the official apps show them.

## Working on it

```bash
npm ci              # also applies the patches in patches/
npm audit           # checks the lockfile, including development tools
npm run demo        # builds and opens the app with made-up chats
npm run dev         # builds again at every change
npm start           # runs what was built, with your account
npm test
npm run lint        # prettier and xo
npm run build       # checks the types and makes what is installed
```

The pictures of the README are of the app with made-up chats: new ones must be too.

Use the demo for anything about the screen: it costs no requests, and nobody receives your tests. The settings are the real ones.

Before a commit, `npm run lint`, `npm test` and `npm run build` must pass. Commit messages are one line that says what changed, after `[ADD]`, `[MOD]`, `[FIX]` or `[DEL]`. Work goes on in branches from `develop`; `main` has what is released.

### Dependency updates

The Instagram library and its promise wrapper share the Cypress fork of `request`. Keep the override and the `image-size` import in its patch in sync with the lockfile. Test cookies, redirects and photo dimensions with `npx ava tests/private-data.test.ts tests/photo.test.ts`. These tests use local servers and made-up data.

The other security overrides cover notification IDs and the file matching and archive tools used by the test and lint suites. Remove an override when its parent accepts a patched version. Verify with a clean `npm ci`, `npm ls --all` and `npm audit`. CI checks all severities on Linux with Node 24.

## How it is made

```plaintext
source/
├── cli.ts            Start: settings, logs, checks on the connections
├── config.ts         Settings, and where the files are
├── commands/         One file for each command of the shell
├── chat/             What a chat is, whatever the service: no React, no network
├── connectors/       One folder for each service
├── media/            Photos, videos, voice messages and the clipboard
├── storage/          Secrets on the disk
├── ui/               The screen: views, components, hooks
├── demo/             Made-up chats, left out of what is installed
└── utils/
```

- `ui` and `chat` never import from `connectors`: they know only `chat/hub.ts`, and it knows only `chat/connector.ts`. See [docs/connectors.md](docs/connectors.md).
- What must be right (what is read, what was sent, what a key does) is outside of React, in plain functions and classes that can be tried on their own.
- How the screen behaves, and why, is in [docs/interface.md](docs/interface.md). What must stay private is in [docs/privacy.md](docs/privacy.md). Read them before changing those parts, and change them too.
- Comments say why, in simple English. No comment is better than one that repeats the code.
- A new dependency has to be worth it: each one can read everything the app reads.

## Tests

They are in `tests/` and use [AVA](https://github.com/avajs/ava). `_fake-chat.tsx` opens the whole screen with a made-up service: write keys, and look at what is on the screen.

```tsx
const connector = makeConnector();
const {press, waitFor} = await open(t, connector);
await waitFor('hello from alice');
await press(ENTER, 'hi', ENTER);
await connector.waitForCall('send');
```

Tests never connect to a service, never touch the real Keychain, clipboard or settings, and have only made-up names in them.
