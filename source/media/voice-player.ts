import type {MediaFile, Message, VoiceMessage} from '../chat/types.js';
import {formatDuration} from '../utils/dates.js';
import type {MediaDownload} from './media-download.js';
import {startPlayback} from './video-player.js';

const SPEEDS = [1, 1.5, 2] as const;
// Skipping goes on for as long as the key is pressed: the sound starts after it
const SKIP_DELAY_MS = 150;

/** The voice message being listened to, playing or paused */
export type VoicePlayback = {
	readonly message: VoiceMessage;
	readonly isPlaying: boolean;
	/** In seconds */
	readonly position: number;
	readonly speed: number;
};

type VoicePlayerOptions = {
	readonly getSpeed: () => number;
	/** What to play once a message ends, if there is something */
	readonly getNext?: (message: VoiceMessage) => VoiceMessage | undefined;
	/** Called each time the sound of a message really starts */
	readonly onSound?: (message: VoiceMessage) => void;
	/** Called when the speed changes, to start from it the next time */
	readonly onSpeed: (speed: number) => void;
	readonly onError: (message: string) => void;
	readonly play?: typeof startPlayback;
	readonly download: (file: MediaFile) => MediaDownload;
};

export type VoicePlayer = {
	readonly subscribe: (listener: () => void) => () => void;
	readonly getPlayback: () => VoicePlayback | undefined;
	/** Starts a message, or pauses and resumes the one there is */
	readonly toggle: (message?: VoiceMessage) => void;
	readonly pause: () => void;
	readonly skip: (seconds: number) => void;
	/** Goes to a point between 0, the beginning, and 1, the end */
	readonly moveTo: (progress: number) => void;
	readonly changeSpeed: () => void;
	readonly close: () => void;
};

const getSeconds = ({durationMs}: VoiceMessage) =>
	durationMs ? durationMs / 1000 : undefined;

/** How much was heard, from 0 to 1 */
export function getVoiceProgress({message, position}: VoicePlayback): number {
	const duration = getSeconds(message);
	return duration ? Math.min(1, position / duration) : 0;
}

/** The voice message that the same person sent right after another. */
export function getNextVoice(
	messages: readonly Message[],
	{id, userId}: VoiceMessage,
): VoiceMessage | undefined {
	const index = messages.findIndex(message => message.id === id);
	const next = index === -1 ? undefined : messages[index + 1];
	return next?.itemType === 'voice' && next.userId === userId
		? next
		: undefined;
}

/** Changes when the time or a wave of 12 or 20 bars do */
const getStep = (playback: VoicePlayback) =>
	`${Math.floor(playback.position)} ${Math.floor(getVoiceProgress(playback) * 60)}`;

/** `0:09`, or `0:04 / 0:09` for the one being listened to */
export function formatVoiceTime(
	message: VoiceMessage,
	playback?: VoicePlayback,
): string {
	return [
		playback && formatDuration(Math.floor(playback.position) * 1000),
		message.durationMs && formatDuration(message.durationMs),
	]
		.filter(Boolean)
		.join(' / ');
}

/**
 * Plays one voice message at a time. It is outside of React and of the open
 * chat, so that the sound goes on whatever is on screen.
 */
export function createVoicePlayer({
	getSpeed,
	getNext,
	onSound,
	onSpeed,
	onError,
	play = startPlayback,
	download,
}: VoicePlayerOptions): VoicePlayer {
	const listeners = new Set<() => void>();
	let playback: VoicePlayback | undefined;
	// The latest stays in memory: hearing it again asks for nothing
	let latest: {ref: string; media: MediaDownload} | undefined;
	let stopSound: (() => void) | undefined;
	let timer: NodeJS.Timeout | undefined;

	const update = (next: VoicePlayback | undefined) => {
		playback = next;
		for (const listener of listeners) listener();
	};

	const silence = () => {
		clearTimeout(timer);
		stopSound?.();
		stopSound = undefined;
	};

	const forgetMedia = () => {
		latest?.media.stop();
		latest = undefined;
	};

	const end = () => {
		silence();
		update(undefined);
	};

	/** Before the end some of it may still be downloading */
	const close = () => {
		forgetMedia();
		end();
	};

	const follow = (position: number) => {
		if (!playback) return;
		const previous = getStep(playback);
		const next = {...playback, position};
		// Drawing the same again would only keep the computer busy
		if (getStep(next) === previous) playback = next;
		else update(next);
	};

	const start = () => {
		if (!playback) return;
		silence();
		const {message, position, speed} = playback;
		const {ref} = message.file;
		if (latest?.ref !== ref) {
			forgetMedia();
			latest = {ref, media: download(message.file)};
		}

		let hasSound = false;
		stopSound = play({
			media: latest.media,
			hasSound: true,
			startAt: position,
			speed,
			onProgress(position) {
				if (!hasSound) onSound?.(message);
				hasSound = true;
				follow(position);
			},
			onEnd() {
				if (!playNext()) end();
			},
			onError(problem) {
				close();
				onError(problem);
			},
		});
	};

	const playNext = (): boolean => {
		if (!playback?.isPlaying) return false;
		const {speed} = playback;
		const message = getNext?.(playback.message);
		if (!message) return false;

		silence();
		update({message, isPlaying: true, position: 0, speed});
		// Held down, the key that skips can go through more than one
		timer = setTimeout(start, SKIP_DELAY_MS);
		return true;
	};

	const goTo = (position: number) => {
		if (!playback) return;
		if (position >= (getSeconds(playback.message) ?? Infinity)) {
			if (!playNext()) close();
			return;
		}

		update({...playback, position: Math.max(0, position)});
		if (!playback.isPlaying) return;
		silence();
		timer = setTimeout(start, SKIP_DELAY_MS);
	};

	return {
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getPlayback: () => playback,
		toggle(message) {
			if (message && message.id !== playback?.message.id) {
				update({message, isPlaying: true, position: 0, speed: getSpeed()});
				start();
			} else if (playback) {
				const isPlaying = !playback.isPlaying;
				update({...playback, isPlaying});
				if (isPlaying) start();
				else silence();
			}
		},
		pause() {
			silence();
			if (playback?.isPlaying) update({...playback, isPlaying: false});
		},
		skip(seconds) {
			if (playback) goTo(playback.position + seconds);
		},
		moveTo(progress) {
			const duration = playback && getSeconds(playback.message);
			if (duration) goTo(progress * duration);
		},
		changeSpeed() {
			if (!playback) return;
			const {speed: current} = playback;
			const speed = SPEEDS.find(value => value > current) ?? SPEEDS[0];
			onSpeed(speed);
			update({...playback, speed});
			if (playback.isPlaying) start();
		},
		close,
	};
}
