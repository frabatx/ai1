import fs from 'node:fs/promises';
import path from 'node:path';
import {ConfigManager} from '../config.js';
import {createContextualLogger} from '../utils/logger.js';
import {getEmojiByName} from '../utils/emoji.js';
import {getErrorText, notLoadedMessage} from '../utils/error-text.js';
import {getChatSettings} from '../utils/chat-settings.js';
import {resolveUserPath} from '../utils/path-utils.js';
import {readAll} from '../media/media-download.js';
import {readMedia} from '../media/to-send.js';
import type {Connector} from './connector.js';
import type {ChatState, Message, Thread} from './types.js';
import {isViewable, pickFile} from './viewable.js';

const logger = createContextualLogger('ChatCommands');

export type ChatCommandContext = {
	readonly connector: Connector;
	readonly chatState: ChatState;
	/** Whether the open chat is loaded: before, it may not be the right one */
	readonly isReady: boolean;
	readonly setChatState: React.Dispatch<React.SetStateAction<ChatState>>;
	/** Numbers shown next to the messages that can be opened */
	readonly viewNumbers?: ReadonlyMap<string, number>;
	/** Opens a message in the viewer; returns a message when it cannot */
	readonly onOpenMessage?: (message: Message) => Promise<string | undefined>;
	readonly onOpenSettings?: () => void;
	readonly onAccepted?: (thread: Thread) => void;
	/** Sends a text as an answer to a message */
	readonly onReply?: (text: string, original: Message) => Promise<void>;
};

/** Nothing was done: what was typed goes back to the user, with the reason */
export type NotDone = {readonly notDone: string};

// Handler will return a system message when needed, or void otherwise
export type ChatCommandHandler = (
	argument: string,
	context: ChatCommandContext,
) => Promise<string | NotDone | void> | string | NotDone | void;

export type ChatCommand = {
	readonly description: string;
	readonly handler: ChatCommandHandler;
	/**
	 * Tells nothing to the others: it also works on a request that is not
	 * accepted yet, or before the chat is loaded
	 */
	readonly isQuiet?: boolean;
};

const selectFirstMessage = 'Select a message first';
export const acceptFirstMessage = 'Accept the request first with :accept';

/** Why nothing can ever be written in a chat as it is, if so */
export const getRefusal = ({
	isRequest,
	isReadOnly,
}: Thread): string | undefined => {
	if (isRequest) return acceptFirstMessage;
	return isReadOnly ? 'Here you can only read' : undefined;
};

/** Why nothing can be sent in a chat now, if so */
const getSendProblem = ({
	chatState,
	isReady,
}: ChatCommandContext): string | undefined => {
	const refusal =
		chatState.currentThread && getRefusal(chatState.currentThread);
	return refusal ?? (isReady ? undefined : notLoadedMessage);
};

/** The selected message, unless it is still on its way. */
const getSelected = ({
	messages,
	selectedMessageId,
}: ChatState): Message | undefined =>
	messages.find(
		({id, delivery}) => id === selectedMessageId && delivery !== 'sending',
	);

/** What a message has to save, and how to call it if the user does not say it */
function getFile(message: Message) {
	const id = message.id.replaceAll(/[^\w-]/g, '_');
	if (message.itemType === 'file') {
		// Who sent it chose the name: it must not choose the folder too
		const extension = path
			.extname(message.name)
			.replaceAll(/[^\w.]/g, '')
			.slice(0, 12);
		const base = path
			.basename(message.name, path.extname(message.name))
			.replaceAll(/[^\p{L}\p{N} _-]/gu, '_')
			.slice(0, 80);
		return {file: message.file, name: `${base || 'file'}_${id}`, extension};
	}

	if (message.itemType !== 'media') return undefined;
	const {photos, videos} = message.media;
	return {
		file: pickFile(videos, Infinity) ?? pickFile(photos, Infinity),
		name: `media_${id}`,
		extension: videos.length > 0 ? '.mp4' : '.jpg',
	};
}

export const chatCommands: Record<string, ChatCommand> = {
	reply: {
		description: 'Reply to the selected message. Usage: :reply [text]',
		async handler(text, {chatState, setChatState, onReply}) {
			const original = getSelected(chatState);
			if (!original) {
				return {
					notDone: 'Select the message to reply to first: press Tab, then r.',
				};
			}

			if (!text) return 'Usage: :reply <text>';
			setChatState(previous => ({
				...previous,
				selectedMessageId: undefined,
			}));
			await onReply?.(text, original);
			return;
		},
	},
	react: {
		description:
			'React to the selected message. Usage: :react [emoji|:emoji_name:]',
		async handler(argument, {connector, chatState, setChatState}) {
			let emojiInput = argument || '❤️';

			const messageToReactTo = getSelected(chatState);
			if (!messageToReactTo || !chatState.currentThread) {
				return selectFirstMessage;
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

			await connector.sendReaction(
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
		async handler(argument, {connector, chatState}) {
			if (!argument) return 'Usage: :upload <path-to-file>';

			// Autocomplete adds a "#", and terminals can put quotes around it
			const filePath = resolveUserPath(
				argument.replace(/^#/, '').replaceAll(/^["']|["']$/g, ''),
			);

			if (!chatState.currentThread) {
				return;
			}

			const media = await readMedia(filePath);
			await connector.sendMedia(chatState.currentThread.id, [media], 'keep');
			return `${media.kind === 'photo' ? 'Photo' : 'Video'} uploaded: ${filePath}`;
		},
	},
	unsend: {
		description: 'Unsend the selected message. Usage: :unsend',
		async handler(_argument, {connector, chatState, setChatState}) {
			const messageToUnsend = getSelected(chatState);
			if (!messageToUnsend) {
				return selectFirstMessage;
			}

			if (!messageToUnsend.isOutgoing) {
				return 'You can only unsend your own messages.';
			}

			if (!chatState.currentThread) {
				return;
			}

			await connector.unsend(chatState.currentThread.id, messageToUnsend.id);
			setChatState(previous => ({
				...previous,
				messages: previous.messages.filter(m => m.id !== messageToUnsend.id),
				selectedMessageId: undefined,
			}));
			return;
		},
	},
	view: {
		description:
			'Open a photo, video or reel, or play a voice message. Usage: :view [number], where the number is shown in the message',
		isQuiet: true,
		async handler(
			number,
			{chatState, setChatState, viewNumbers, onOpenMessage},
		) {
			const settings = getChatSettings();
			const viewable = chatState.messages.filter(message =>
				isViewable(message, settings),
			);
			const selected = getSelected(chatState);

			let target: Message | undefined;
			if (number) {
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
		isQuiet: true,
		handler(_argument, {onOpenSettings}) {
			onOpenSettings?.();
		},
	},
	accept: {
		description: 'Accept this message request. Usage: :accept',
		isQuiet: true,
		async handler(_argument, {connector, chatState, setChatState, onAccepted}) {
			const thread = chatState.currentThread;
			if (!thread?.isRequest) {
				return 'This chat is not a message request.';
			}

			await connector.acceptRequest(thread.id);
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
			'Save the selected photo, video or file. Usage: :download [path]. A file that is already there is left as it is',
		isQuiet: true,
		async handler(typed, {connector, chatState, setChatState}) {
			const message = getSelected(chatState);
			if (!message) return selectFirstMessage;
			const found = getFile(message);
			if (!found) return 'Only photos, videos and files can be saved.';
			const {file, name, extension} = found;
			if (!file) return 'This media is no longer available.';

			const filePath = typed
				? resolveUserPath(typed)
				: path.join(ConfigManager.getInstance().getDownloadDir(), name);
			const target = path.extname(filePath)
				? filePath
				: `${filePath}${extension}`;
			const data = await readAll(connector.download(file));
			await fs.mkdir(path.dirname(target), {recursive: true});
			try {
				await fs.writeFile(target, data, {flag: 'wx', mode: 0o600});
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
				return `Already there: ${target}`;
			}

			setChatState(previous => ({
				...previous,
				selectedMessageId: undefined,
			}));
			return `Saved in ${target}`;
		},
	},
};

export type ChatCommandResult = {
	isCommand: boolean;
	/** Whether what was typed was used, or can be: if not, it is given back */
	isDone: boolean;
	systemMessage: string | undefined;
	/** What is not a command, as the other person has to read it */
	textToSend?: string;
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
		const systemMessage = getSendProblem(context);
		return {
			isCommand: false,
			isDone: systemMessage === undefined,
			systemMessage,
			// '::' is for a text that starts with a ':'
			textToSend: text.startsWith('::') ? text.slice(1) : text,
		};
	}

	const [, cmd = '', argument = ''] = /^:(\S*)\s*(.*)$/s.exec(text.trim())!;
	const command = Object.hasOwn(chatCommands, cmd)
		? chatCommands[cmd]
		: undefined;
	const refuse = (systemMessage: string) => ({
		isCommand: true,
		isDone: false,
		systemMessage,
	});

	if (!command) return refuse(`Unknown command: :${cmd}`);
	const problem = command.isQuiet ? undefined : getSendProblem(context);
	if (problem) return refuse(problem);

	logger.debug(`Executing chat command: ${cmd}`);
	try {
		const result = await command.handler(argument, context);
		return typeof result === 'object'
			? refuse(result.notDone)
			: {isCommand: true, isDone: true, systemMessage: result ?? undefined};
	} catch (error) {
		logger.error(`Command :${cmd} failed`, error);
		return refuse(`Error in command :${cmd}: ${getErrorText(error)}`);
	}
}
