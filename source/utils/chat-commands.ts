import fs from 'node:fs';
import path from 'node:path';
import type {InstagramClient} from '../client.js';
import type {ChatState, Message, Thread} from '../types/instagram.js';
import type {ScrollViewRef} from '../ui/components/scroll-view.js';
import {ConfigManager} from '../config.js';
import {preprocessMessage} from './preprocess.js';
import {createContextualLogger} from './logger.js';
import {getEmojiByName} from './emoji.js';
import {getErrorText} from './error-text.js';
import {getChatSettings} from './chat-settings.js';
import {isViewable} from './viewable.js';

const logger = createContextualLogger('ChatCommands');

export type ChatCommandContext = {
	readonly client: InstagramClient;
	readonly chatState: ChatState;
	readonly setChatState: React.Dispatch<React.SetStateAction<ChatState>>;
	readonly height: number;
	readonly scrollViewRef: React.RefObject<ScrollViewRef | undefined>;
	/** Numbers shown next to the messages that can be opened */
	readonly viewNumbers?: ReadonlyMap<string, number>;
	/** Opens a message in the viewer; returns a message when it cannot */
	readonly onOpenMessage?: (message: Message) => Promise<string | undefined>;
	readonly onOpenSettings?: () => void;
	readonly onAccepted?: (thread: Thread) => void;
	/** Called with a text Instagram has received, to show it right away */
	readonly onSent?: (sent: {
		id: string;
		threadId: string;
		text: string;
		replyTo?: Message;
	}) => void;
};

/** Nothing was done: what was typed goes back to the user, with the reason */
export type NotDone = {readonly notDone: string};

// Handler will return a system message when needed, or void otherwise
export type ChatCommandHandler = (
	arguments_: readonly string[],
	context: ChatCommandContext,
) => Promise<string | NotDone | void> | string | NotDone | void;

export type ChatCommand = {
	readonly description: string;
	readonly handler: ChatCommandHandler;
	/** Tells nothing to who sent a request that is not accepted yet */
	readonly isAllowedInRequests?: boolean;
};

export const acceptFirstMessage = 'Accept the request first with :accept';

/** The selected message, unless it is still on its way to Instagram. */
const getSelected = ({
	messages,
	selectedMessageId,
}: ChatState): Message | undefined =>
	messages.find(
		({id, delivery}) => id === selectedMessageId && delivery !== 'sending',
	);

export const chatCommands: Record<string, ChatCommand> = {
	select: {
		description:
			'Enter message selection mode to react or unsend. Usage: :select',
		isAllowedInRequests: true,
		handler(_arguments, {setChatState, chatState}) {
			if (chatState.messages.length === 0) {
				return 'No messages to select from.';
			}

			setChatState(previous => ({
				...previous,
				isSelectionMode: true,
				selectedMessageId: previous.messages.at(-1)?.id,
			}));
			return;
		},
	},
	reply: {
		description: 'Reply to the selected message. Usage: :reply [text]',
		async handler(arguments_, {client, chatState, setChatState, onSent}) {
			const messageToReplyTo = getSelected(chatState);
			if (!messageToReplyTo || !chatState.currentThread) {
				return {
					notDone: 'Select the message to reply to first: press Tab, then r.',
				};
			}

			const text = arguments_.join(' ');
			if (!text) {
				return 'Usage: :reply <text>';
			}

			const threadId = chatState.currentThread.id;
			// Preprocess the reply text to handle emojis and file references
			const processedText = await preprocessMessage(text, {client, threadId});

			if (processedText) {
				const id = await client.sendReply(
					threadId,
					processedText,
					messageToReplyTo,
				);
				onSent?.({
					id,
					threadId,
					text: processedText,
					replyTo: messageToReplyTo,
				});
			}

			setChatState(previous => ({
				...previous,
				selectedMessageId: undefined,
			}));

			return;
		},
	},
	react: {
		description:
			'React to the selected message. Usage: :react [emoji|:emoji_name:]',
		async handler(arguments_, {client, chatState, setChatState}) {
			let [emojiInput = '❤️'] = arguments_;

			const messageToReactTo = getSelected(chatState);
			if (!messageToReactTo || !chatState.currentThread) {
				return 'Usage: :select to enter selection mode first.';
			}

			// Check if input is in :emoji_name: format and convert it
			if (emojiInput.startsWith(':') && emojiInput.endsWith(':')) {
				const emojiName = emojiInput.slice(1, -1);
				const convertedEmoji = getEmojiByName(emojiName);
				if (convertedEmoji) {
					emojiInput = convertedEmoji;
				} else {
					return `Unknown emoji name: ${emojiName}`;
				}
			}

			await client.sendReaction(
				chatState.currentThread.id,
				messageToReactTo.id,
				emojiInput,
			);

			setChatState(previous => ({
				...previous,
				selectedMessageId: undefined,
			}));

			return;
		},
	},
	upload: {
		description:
			'Upload a photo or video to the current thread. Usage: :upload <path>',
		async handler(arguments_, {client, chatState}) {
			// Join all parts so paths containing spaces work without quoting
			let filePath = arguments_.join(' ').trim();
			if (!filePath) {
				return 'Usage: :upload <path-to-file>';
			}

			// Strip leading '#' (inserted by autocomplete)
			if (filePath.startsWith('#')) {
				filePath = filePath.slice(1);
			}

			// Strip surrounding single or double quotes
			filePath = filePath.replaceAll(/^["']|["']$/g, '');

			if (!chatState.currentThread) {
				return;
			}

			const lowerPath = filePath.toLowerCase();
			const isImage = /\.(jpg|jpeg|png|gif)$/.test(lowerPath);
			const isVideo = /\.(mp4|mov|avi|mkv)$/.test(lowerPath);

			if (isImage) {
				await client.sendPhoto(chatState.currentThread.id, filePath);
				return `Image uploaded: ${filePath}`;
			}

			if (isVideo) {
				await client.sendVideo(chatState.currentThread.id, filePath);
				return `Video uploaded: ${filePath}`;
			}

			return {
				notDone: 'Unsupported file type. Please upload an image or video.',
			};
		},
	},
	unsend: {
		description: 'Unsend the selected message. Usage: :unsend',
		async handler(_arguments, {client, chatState, setChatState}) {
			const messageToUnsend = getSelected(chatState);
			if (!messageToUnsend) {
				return 'Usage: :select to enter selection mode first.';
			}

			if (!messageToUnsend.isOutgoing) {
				return 'You can only unsend your own messages.';
			}

			if (!chatState.currentThread) {
				return;
			}

			await client.unsendMessage(
				chatState.currentThread.id,
				messageToUnsend.id,
			);
			setChatState(previous => ({
				...previous,
				messages: previous.messages.filter(m => m.id !== messageToUnsend.id),
				selectedMessageId: undefined,
			}));
			return;
		},
	},
	k: {
		description: 'Scroll up in the message history. Usage: :k',
		isAllowedInRequests: true,
		async handler(_arguments, {height, scrollViewRef}) {
			if (!scrollViewRef.current) {
				return 'ScrollView not available.';
			}

			const scrollAmount = Math.max(1, height * 0.75);
			scrollViewRef.current.scrollTo(curr => curr - scrollAmount);

			return;
		},
	},
	j: {
		description: 'Scroll down in the message history. Usage: :j',
		isAllowedInRequests: true,
		handler(_arguments, {height, scrollViewRef}) {
			if (!scrollViewRef.current) {
				return 'ScrollView not available.';
			}

			const scrollAmount = Math.max(1, height * 0.75);

			scrollViewRef.current.scrollTo(curr => curr + scrollAmount);

			return;
		},
	},
	K: {
		description: 'Scroll to the top of the message history. Usage: :K',
		isAllowedInRequests: true,
		handler(_arguments, {scrollViewRef}) {
			if (!scrollViewRef.current) {
				return 'ScrollView not available.';
			}

			scrollViewRef.current.scrollToStart(false); // Don't load earlier messages

			return;
		},
	},
	J: {
		description: 'Scroll to the bottom of the message history. Usage: :J',
		isAllowedInRequests: true,
		handler(_arguments, {scrollViewRef}) {
			if (!scrollViewRef.current) {
				return 'ScrollView not available.';
			}

			scrollViewRef.current.scrollToEnd(false); // Don't show scroll to bottom message

			return;
		},
	},
	view: {
		description:
			'Open a photo, video or reel, or play a voice message. Usage: :view [number], where the number is shown in the message',
		isAllowedInRequests: true,
		async handler(
			arguments_,
			{chatState, setChatState, viewNumbers, onOpenMessage},
		) {
			const settings = getChatSettings();
			const viewable = chatState.messages.filter(message =>
				isViewable(message, settings),
			);
			const [number] = arguments_;
			const selected = getSelected(chatState);

			let target: Message | undefined;
			if (number !== undefined) {
				target = viewable.find(
					({id}) => String(viewNumbers?.get(id)) === number,
				);
			} else if (selected) {
				target = viewable.find(message => message.id === selected.id);
			} else {
				// Opening view-once media can't be undone: never pick it by default
				for (const message of viewable) {
					if (message.itemType !== 'view_once') target = message;
				}
			}

			if (!target || !onOpenMessage) {
				return viewable.length > 0
					? 'Nothing to open there: use one of the numbers in brackets.'
					: 'Nothing to open in this conversation.';
			}

			setChatState(previous => ({
				...previous,
				selectedMessageId: undefined,
			}));
			return onOpenMessage(target);
		},
	},
	settings: {
		description: 'Change the settings of the app. Usage: :settings',
		isAllowedInRequests: true,
		handler(_arguments, {onOpenSettings}) {
			onOpenSettings?.();
		},
	},
	accept: {
		description: 'Accept this message request. Usage: :accept',
		isAllowedInRequests: true,
		async handler(_arguments, {client, chatState, setChatState, onAccepted}) {
			const thread = chatState.currentThread;
			if (!thread?.isRequest) {
				return 'This chat is not a message request.';
			}

			await client.acceptRequest(thread.id);
			setChatState(previous => ({
				...previous,
				// Another chat may be open by now
				currentThread:
					previous.currentThread?.id === thread.id
						? {...previous.currentThread, isRequest: false}
						: previous.currentThread,
				threads: previous.threads.filter(({id}) => id !== thread.id),
			}));
			onAccepted?.(thread);
			return 'Request accepted: the chat is now in your inbox.';
		},
	},
	download: {
		description:
			'Download media from the selected message. Usage: :download [path]',
		isAllowedInRequests: true,
		async handler(arguments_, {client, chatState, setChatState}) {
			const message = getSelected(chatState);
			if (!message) {
				return 'Usage: :select to enter selection mode first.';
			}

			if (message.itemType !== 'media' || !message.media) {
				return 'Selected message does not contain media.';
			}

			if (!chatState.currentThread) {
				return;
			}

			const configManager = ConfigManager.getInstance();

			// Use CLI argument if provided, otherwise use config value, fallback to default
			const configDownloadDir = configManager.get('advanced.downloadDir');
			const defaultDownloadPath = path.join(
				configDownloadDir,
				`media_${message.id}`,
			);
			const downloadPath = arguments_[0] ?? defaultDownloadPath;

			// Create downloads directory if it doesn't exist
			const downloadDir = path.dirname(downloadPath);
			try {
				if (!fs.existsSync(downloadDir)) {
					fs.mkdirSync(downloadDir, {recursive: true});
				}
			} catch (error) {
				logger.error('Failed to create download directory', error);
				return `Failed to create download directory: ${error instanceof Error ? error.message : 'Unknown error'}`;
			}

			try {
				const downloadedPath = await client.downloadMediaFromMessage(
					message,
					downloadPath,
				);
				setChatState(previous => ({
					...previous,
					selectedMessageId: undefined,
				}));
				return `Media downloaded to: ${downloadedPath}`;
			} catch (error) {
				logger.error('Failed to download media', error);
				return `Failed to download media: ${getErrorText(error)}`;
			}
		},
	},
};

export type ChatCommandResult = {
	isCommand: boolean;
	/** Whether what was typed was used, and can be forgotten */
	isDone: boolean;
	systemMessage: string | undefined;
	processedText?: string;
};

const isSettings = (text: string) => text.trim().toLowerCase() === '/settings';

/** Whether a text is for the app, and not for the other person. */
export const isChatCommand = (text: string): boolean =>
	isSettings(text) || (text.startsWith(':') && !text.startsWith('::'));

export async function parseAndDispatchChatCommand(
	text: string,
	context: ChatCommandContext,
): Promise<ChatCommandResult> {
	if (isSettings(text)) {
		return parseAndDispatchChatCommand(':settings', context);
	}

	if (!isChatCommand(text)) {
		return {
			isCommand: false,
			isDone: true,
			systemMessage: undefined,
			// Allow sending a literal ':' by escaping with '::'
			// Convert '::text' to ':text' and treat as a regular message
			...(text.startsWith('::') && {processedText: text.slice(1)}),
		};
	}

	const [cmd, ...arguments_] = text.slice(1).split(/\s+/);
	const command = Object.hasOwn(chatCommands, cmd!)
		? chatCommands[cmd!]
		: undefined;
	const refuse = (systemMessage: string) => ({
		isCommand: true,
		isDone: false,
		systemMessage,
	});

	if (!command) return refuse(`Unknown command: :${cmd}`);
	if (
		context.chatState.currentThread?.isRequest &&
		!command.isAllowedInRequests
	) {
		return refuse(acceptFirstMessage);
	}

	logger.debug(`Executing chat command: ${cmd}`);
	try {
		const result = await command.handler(arguments_, context);
		return typeof result === 'object'
			? refuse(result.notDone)
			: {isCommand: true, isDone: true, systemMessage: result ?? undefined};
	} catch (error) {
		logger.error(`Command :${cmd} failed`, error);
		return refuse(`Error in command :${cmd}: ${getErrorText(error)}`);
	}
}
