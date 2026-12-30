import {
	createContext,
	useContext,
	useEffect,
	useRef,
	useSyncExternalStore,
} from 'react';
import {ConfigManager} from '../../config.js';
import type {Connector} from '../../chat/connector.js';
import type {Message} from '../../chat/types.js';
import {getChatSettings} from '../../utils/chat-settings.js';
import {getErrorText} from '../../utils/error-text.js';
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
	connector,
	play,
	messages,
	threadId,
	onError,
}: {
	readonly connector: Pick<Connector, 'download'>;
	readonly play?: typeof startPlayback;
	/** The open chat, once its messages are here */
	readonly threadId: string | undefined;
	readonly messages: readonly Message[];
	readonly onError: (message: string) => void;
}): VoicePlayer {
	// Those of the chat where the voice message is, even once it is left
	const messagesRef = useRef(messages);
	const playerRef = useRef<VoicePlayer | undefined>(undefined);
	playerRef.current ??= createVoicePlayer({
		play,
		download: file => connector.download(file),
		onError,
		getSpeed: () => getChatSettings().voiceSpeed,
		getNext: message =>
			getChatSettings().voiceAutoplay
				? getNextVoice(messagesRef.current, message)
				: undefined,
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
