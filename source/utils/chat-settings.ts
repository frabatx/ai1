import {expandEmoticons} from './emoticons.js';
import {emojiNames} from './emoji.js';
import {getAppSetting} from './app-settings.js';

export type ChatSettings = {
	/** Esc goes from the text to the messages, as from inserting in vim */
	readonly vimKeys: boolean;
	readonly previews: 'off' | 'small' | 'medium' | 'large';
	/** How many chats and messages load together */
	readonly chatsAtOnce: number;
	readonly messagesAtOnce: number;
	readonly reels: boolean;
	readonly viewOnce: boolean;
	readonly sound: boolean;
	/** How fast voice messages start; it can be written by hand too */
	readonly voiceSpeed: number;
	/** When a voice message ends, the one right after it starts */
	readonly voiceAutoplay: boolean;
};

/** Reads the `chat.*` settings. */
export const getChatSettings = (): ChatSettings => ({
	vimKeys: getAppSetting('chat.vimKeys'),
	previews: getAppSetting('chat.previews'),
	// Written by hand it can be a number with a comma
	chatsAtOnce: Math.round(getAppSetting('chat.chatsAtOnce')),
	messagesAtOnce: Math.round(getAppSetting('chat.messagesAtOnce')),
	reels: getAppSetting('chat.reels'),
	viewOnce: getAppSetting('chat.viewOnce'),
	sound: getAppSetting('chat.sound'),
	voiceAutoplay: getAppSetting('chat.voiceAutoplay'),
	voiceSpeed: getAppSetting('chat.voiceSpeed'),
});

/** Display only. The draft, sent text and clipboard keep the original Unicode. */
export const formatChatText = (text: string): string =>
	getAppSetting('chat.emoji') === 'names' ? emojiNames(text) : text;

/** Historic text keeps its original spelling when copied. Leave names alone. */
export const formatMessageText = (text: string): string =>
	formatChatText(expandEmoticons(text));
