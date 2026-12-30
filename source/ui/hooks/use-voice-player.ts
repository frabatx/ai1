import {
	createContext,
	useContext,
	useEffect,
	useRef,
	useSyncExternalStore,
} from 'react';
import {ConfigManager} from '../../config.js';
import type {Hub} from '../../chat/hub.js';
import type {Message} from '../../chat/types.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {getErrorText} from '../../utils/error-text.js';
import {remember} from '../../utils/remember.js';
import type {startPlayback} from '../../media/video-player.js';
import {
	createVoicePlayer,
	getNextVoice,
	type VoicePlayback,
	type VoicePlayer,
} from '../../media/voice-player.js';

/** Where the messages find what is playing */
export const VoiceContext = createContext<VoicePlayer | undefined>(undefined);

const neverChanges = () => () => undefined;

/**
 * What is playing, or a part of it. The position changes a few times per second:
 * who selects something else is not drawn again each time.
 */
export function useVoicePlayback<T>(
	select: (playback: VoicePlayback | undefined) => T,
	givenPlayer?: VoicePlayer,
): T {
	const contextPlayer = useContext(VoiceContext);
	const player = givenPlayer ?? contextPlayer;
	return useSyncExternalStore(player?.subscribe ?? neverChanges, () =>
		select(player?.getPlayback()),
	);
}

/** The player of the voice messages: the sound stops when the app is left. */
export function useVoicePlayer({
	hub,
	play,
	messages,
	threadId,
	onError,
}: {
	readonly hub: Pick<Hub, 'download' | 'markAsOpened'>;
	readonly play?: typeof startPlayback;
	/** The open chat, once its messages are here */
	readonly threadId: string | undefined;
	readonly messages: readonly Message[];
	readonly onError: (message: string) => void;
}): VoicePlayer {
	// Those of the chat where the voice message is, even once it is left
	const messagesRef = useRef(messages);
	/** Those whose sender knows that they were heard */
	const toldRef = useRef(new Map<string, true>());
	const playerRef = useRef<VoicePlayer | undefined>(undefined);
	playerRef.current ??= createVoicePlayer({
		play,
		download: file => hub.download(file),
		onError,
		getSpeed: () => getChatSettings().voiceSpeed,
		getNext: message =>
			getChatSettings().voiceAutoplay
				? getNextVoice(messagesRef.current, message)
				: undefined,
		onSound({id, threadId, username, isUnheard}) {
			const told = toldRef.current;
			if (!isUnheard || told.has(id)) return;
			remember(told, id, true);
			hub.markAsOpened(threadId, id, false).catch((error: unknown) => {
				told.delete(id);
				onError(
					`${username} was not told that you listened: ${getErrorText(error)}`,
				);
			});
		},
		onSpeed(speed) {
			ConfigManager.getInstance()
				.set('chat.voiceSpeed', speed)
				.catch((error: unknown) => {
					onError(`Speed not saved: ${getErrorText(error)}`);
				});
		},
	});
	const player = playerRef.current;
	useEffect(() => player.close, [player]);
	useEffect(() => {
		const heard = player.getPlayback()?.message.threadId;
		if (threadId && (!heard || threadId === heard)) {
			messagesRef.current = messages;
		}
	});
	return player;
}
