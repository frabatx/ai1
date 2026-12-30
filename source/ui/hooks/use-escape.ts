import type {EventEmitter} from 'node:events';
import {useEffect, useLayoutEffect, useMemo, useReducer, useRef} from 'react';
import {useStdin} from 'ink';

const ESCAPE = '\u001B';
const PASTE_START = `${ESCAPE}[200~`;
const PASTE_END = `${ESCAPE}[201~`;
// Without letters, digits, spaces, Enter and Backspace, which Ink knows, and
// without what begins the other sequences
// eslint-disable-next-line no-control-regex
const unknownKey = /^\u001B([^\u001B\r\b\u007F a-zA-Z\d])$/u;
// Escape and then a sequence, unless it is that of an arrow or the like: some
// terminals send those with Alt in this way
const afterEscape =
	// eslint-disable-next-line no-control-regex
	/^\u001B(?!\u001B(?:o|\[{1,2}[\d;]*)[a-hp-sz~]$)\u001B./is;
// What can come together with an Enter that was really pressed: arrows, Home,
// End and the like, the mouse, and the window that gets or loses the focus
const harmless =
	// eslint-disable-next-line no-control-regex
	/^\u001B(?:O[A-DFH]|\[(?:(?:1;[\d:]+)?[A-DFH]|[1-8](?:;[\d:]+)?~|[IO]|<\d+;\d+;\d+[Mm]))$/;
// Some terminals send Enter by its number, and also tell when a key goes up
// eslint-disable-next-line no-control-regex
const enter = /^(?:\r|\u001B\[13(?:;[\d:;]*)?u)$/;
// eslint-disable-next-line no-control-regex
const release = /^\u001B\[\d+;\d+:3(?:;[\d:]*)?[A-Za-z~]$/;
// The keys with Ctrl, and Backspace: a busy app reads them together with the
// text around them, or many of them when one is held down
// eslint-disable-next-line no-control-regex
const controlKey = /([\u0001-\u0008\u000B\u000C\u000E-\u001A\u007F])/;
// Without more for this long, the end of a pasted text will not come
const PASTE_WAIT_MS = 1000;
// Ink waits 20 ms for the rest of a sequence: what follows an Enter may be told
// only then
const ENTER_WAIT_MS = 25;

type Event = {
	readonly name: string;
	readonly value: string;
	/** When it came, in milliseconds */
	readonly time: number;
	/** Whether it is an Enter that came with something else */
	isDoubted: boolean;
	/** Whether what follows needs what this did to be on screen */
	readonly isPiece: boolean;
};

/** Whether something is, or comes from, a sequence that Ink may not know. */
const isDoubtful = (name: string, value: string): boolean =>
	name === 'paste' ||
	(value.startsWith(ESCAPE) && !harmless.test(value) && !enter.test(value));

/** The same keys as the terminals that name them would send them, with Alt. */
function nameKey(character: string): string {
	const code = character.codePointAt(0)!;
	// Those with Ctrl are the first of the table, and Tab is among them
	return code < 32 && character !== '\t'
		? `${ESCAPE}[${code + 96};7u`
		: `${ESCAPE}[${code};3u`;
}

/**
 * A key that comes together with Escape looks like that key with Alt. Ink says
 * so only for some: the others would seem pressed on their own, and a pasted
 * text would come as if it was typed.
 *
 * Whatever the pieces are, an Enter that comes in the same instant as one of
 * them was not pressed to send: it counts for nothing. That is why each Enter
 * waits an instant, too short to notice.
 */
export function useEscapeSequences(): void {
	const {internal_eventEmitter: emitter} = useStdin() as {
		internal_eventEmitter?: EventEmitter;
	};

	useEffect(() => {
		if (!emitter) return;

		const emit = emitter.emit.bind(emitter);
		let pasted: string | undefined;
		let timer: NodeJS.Timeout | undefined;
		const emitPasted = (text: string): boolean => {
			clearTimeout(timer);
			pasted = undefined;
			return emit('paste', text);
		};

		const addPasted = (piece: string): boolean => {
			// Its end can also come in two pieces
			const text = (pasted ?? '') + piece;
			const end = text.indexOf(PASTE_END);
			if (end !== -1) {
				const rest = text.slice(end + PASTE_END.length);
				emitPasted(text.slice(0, end));
				return enter.test(rest) || emitKey(rest);
			}

			pasted = text;
			clearTimeout(timer);
			timer = setTimeout(emitPasted, PASTE_WAIT_MS, text);
			return true;
		};

		const emitKey = (key: string): boolean => {
			if (pasted !== undefined) return addPasted(key);
			// The end of a text that was already given for finished
			if (key === '' || key === PASTE_END) return true;
			if (key.startsWith(PASTE_START)) {
				return addPasted(key.slice(PASTE_START.length));
			}

			// Such as what the mouse does, or a text that is pasted
			if (key === ESCAPE + PASTE_START || afterEscape.test(key)) {
				emit('input', ESCAPE);
				return emitKey(key.slice(1));
			}

			const character = unknownKey.exec(key)?.[1];
			if (character) return emit('input', nameKey(character));
			return emit('input', key);
		};

		// An Enter stops here, with all that comes after it, until it is sure that
		// nothing doubtful came within an instant of it, before or after
		const events: Event[] = [];
		let lastDoubt = -Infinity;
		let doubtTimer: NodeJS.Timeout | undefined;
		let enterTimer: NodeJS.Timeout | undefined;
		let isWaiting = false;
		let isMounted = true;

		const emitEvent = ({name, value}: Event) => {
			if (name === 'paste' && pasted === undefined) emit(name, value);
			else emitKey(value);
		};

		/** The rest comes once what an Enter did is on screen */
		const waitForScreen = () => {
			isWaiting = true;
			setImmediate(() => {
				isWaiting = false;
				readEvents();
			});
		};

		const readEvents = () => {
			clearTimeout(enterTimer);
			if (!isMounted || isWaiting) return;

			for (let event = events[0]; event; event = events[0]) {
				const {name, value, time, isDoubted} = event;
				const isEnter =
					name === 'input' && enter.test(value) && pasted === undefined;
				if (!isEnter) {
					events.shift();
					emitEvent(event);
					if (!event.isPiece) continue;
					waitForScreen();
					return;
				}

				if (isDoubted) {
					events.shift();
					continue;
				}

				const wait = time + ENTER_WAIT_MS - performance.now();
				if (wait > 0) {
					enterTimer = setTimeout(() => {
						// A busy computer may still have to read what came meanwhile
						setImmediate(readEvents);
					}, Math.ceil(wait));
					return;
				}

				events.shift();
				emitEvent(event);
				waitForScreen();
				return;
			}
		};

		const addEvent = (name: string, value: string): boolean => {
			if (release.test(value)) return true;

			const time = performance.now();
			if (isDoubtful(name, value)) {
				lastDoubt = time;
				clearTimeout(doubtTimer);
				// Drawing what it did takes a while, and an Enter waits for that
				doubtTimer = setTimeout(() => {
					lastDoubt = performance.now();
				}, 0);
				for (const event of events) event.isDoubted = true;
			}

			const isDoubted = time - lastDoubt < ENTER_WAIT_MS;
			const pieces =
				name === 'input' && !value.startsWith(ESCAPE)
					? value.split(controlKey).filter(Boolean)
					: [value];
			const isPiece = pieces.length > 1;
			for (const piece of pieces) {
				events.push({name, value: piece, time, isDoubted, isPiece});
			}

			// What the terminal sent together is read together
			queueMicrotask(readEvents);
			return true;
		};

		Object.assign(emitter, {
			emit: (name: string, ...values: unknown[]) =>
				(name === 'input' || name === 'paste') && typeof values[0] === 'string'
					? addEvent(name, values[0])
					: emit(name, ...values),
		});

		return () => {
			isMounted = false;
			clearTimeout(timer);
			clearTimeout(enterTimer);
			clearTimeout(doubtTimer);
			// The one of its class is back
			Reflect.deleteProperty(emitter, 'emit');
		};
	}, [emitter]);
}

/**
 * Several keys can come before what Escape did is on screen: they would act on
 * what the user is moving away from, and an Enter would send it.
 */
export function useEscapeLock(): {isLocked: () => boolean; lock: () => void} {
	const isLockedRef = useRef(false);
	const [, countLocks] = useReducer((count: number) => count + 1, 0);
	useLayoutEffect(() => {
		isLockedRef.current = false;
	});

	return useMemo(
		() => ({
			isLocked: () => isLockedRef.current,
			lock() {
				isLockedRef.current = true;
				countLocks();
			},
		}),
		[],
	);
}
