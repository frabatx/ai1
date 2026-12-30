import {ConfigManager} from '../config.js';

export type ChatSettings = {
	/** Esc goes from the text to the messages, as from inserting in vim */
	readonly vimKeys: boolean;
	readonly previews: 'off' | 'small' | 'large';
	readonly reels: boolean;
	readonly viewOnce: boolean;
	readonly sound: boolean;
	/** How fast voice messages start; it can be written by hand too */
	readonly voiceSpeed: number;
	/** When a voice message ends, the one right after it starts */
	readonly voiceAutoplay: boolean;
};

/** Reads the `chat.*` settings. */
export function getChatSettings(): ChatSettings {
	const config = ConfigManager.getInstance();
	const previews = config.get<unknown>('chat.previews', 'small');
	const voiceSpeed = Number(config.get<unknown>('chat.voiceSpeed', 1));
	return {
		vimKeys: config.get<boolean>('chat.vimKeys', false),
		previews:
			previews === 'off' || previews === 'small' || previews === 'large'
				? previews
				: 'small',
		reels: config.get<boolean>('chat.reels', true),
		viewOnce: config.get<boolean>('chat.viewOnce', true),
		sound: config.get<boolean>('chat.sound', true),
		voiceAutoplay: config.get<boolean>('chat.voiceAutoplay', true),
		voiceSpeed: voiceSpeed >= 0.5 && voiceSpeed <= 4 ? voiceSpeed : 1,
	};
}
