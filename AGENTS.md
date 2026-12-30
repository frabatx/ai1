# For coding agents

AI1 is a chat for the terminal (TypeScript, Ink 7, React 19, Pastel) where every messaging service has the same screen. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: commands, structure and rules are there.

- Try changes with `npm run demo` and `npm test`. Never log in, send messages or make requests to a service on your own: they reach real people, from a real account.
- Never read sessions, keys, logs or the clipboard of the user. Tests set their own folders with `tests/_temporary-home.ts`: import it before anything that reads the settings.
- Never write real names, messages or answers of a service in the code, tests, logs or commits.
- `ui` and `chat` know only the `Hub` and the type `Connector`. If the screen needs to know which service it is, the connector is missing something.
- Imports are ESM, with `.js` at the end.
- `eslint-disable` only for one line, with the reason.
- Ink draws in a string during tests: look at `getFrame()`, and wait with `waitFor` rather than for a fixed time.
- Libraries are changed with `patch-package`: see `patches/`.
