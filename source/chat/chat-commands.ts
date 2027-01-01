import fs from 'node:fs/promises';
import path from 'node:path';
import {fileTypeFromBuffer} from 'file-type';
import {ConfigManager} from '../config.js';
import {createContextualLogger} from '../utils/logger.js';
import {expandEmoticons, startsWithEmoticon} from '../utils/emoticons.js';
import {getEmojiByName, startsWithEmojiName} from '../utils/emoji.js';
import {getErrorText, notLoadedMessage} from '../utils/error-text.js';
import {getChatSettings} from '../utils/chat-settings.js';
import {findDroppedFiles, resolveUserPath} from '../utils/path-utils.js';
import {readAll} from '../media/media-download.js';
import {readMedia, type MediaToSend} from '../media/to-send.js';
import {isOwnRef} from './chat-updates.js';
import type {VideoCall} from './video-call.js';
import type {Hub} from './hub.js';
import type {Message, Thread} from './types.js';
import {isViewable, pickFile} from './viewable.js';

const logger = createContextualLogger('ChatCommands');

export type ChatCommandContext = {
	readonly hub: Hub;
	/** The open chat, and what is shown of it */
	readonly thread: Thread;
	readonly messages: readonly Message[];
	readonly selectedMessageId?: string;
	/** Whether the open chat is loaded: before, it may not be the right one */
	readonly isReady: boolean;
	readonly clearSelection: () => void;
	/** Numbers shown next to the messages that can be opened */
	readonly viewNumbers?: ReadonlyMap<string, number>;
	/** Opens a message in the viewer; returns a message when it cannot */
	readonly onOpenMessage?: (message: Message) => Promise<string | undefined>;
	readonly onVideoCall?: (plan: VideoCall) => void;
	readonly onOpenHelp?: () => void;
	readonly onOpenSettings?: () => void;
	readonly onCheck?: () => Promise<string | undefined>;
	readonly onAccepted?: (thread: Thread) => void;
	/** Called when a message was taken back */
	readonly onUnsent?: (message: Message) => void;
	/** Sends a text as an answer to a message */
	readonly onReply?: (text: string, original: Message) => Promise<void>;
	/** Sends photos and videos that stay in the chat, once they are ready */
	readonly onUpload?: (
		read: () => Promise<readonly MediaToSend[]>,
	) => Promise<void>;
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
	thread,
	isReady,
}: ChatCommandContext): string | undefined =>
	getRefusal(thread) ?? (isReady ? undefined : notLoadedMessage);

/** The selected message, unless it is still on its way. */
const getSelected = ({
	messages,
	selectedMessageId,
}: ChatCommandContext): Message | undefined =>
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

/** A sticker may be a thumbnail or an original in a different format. */
async function stickerExtension(data: Uint8Array): Promise<string> {
	const {ext} = (await fileTypeFromBuffer(data)) ?? {};
	return ext && ['webp', 'png', 'gif', 'jpg', 'mp4'].includes(ext)
		? `.${ext}`
		: '.bin';
}

/** The files that follow a command, however the terminal writes them */
async function getPaths(argument: string): Promise<string[]> {
	const dropped = await findDroppedFiles(argument);
	if (dropped) return dropped;

	// Autocomplete adds a "#" before each path, and quotes around it
	const tagged = [...argument.matchAll(/#(?:"([^"]+)"|'([^']+)'|(\S+))/g)];
	const typed =
		tagged.length > 1
			? tagged.map(([, double, single, plain]) => double ?? single ?? plain!)
			: [argument.replace(/^#/, '').replaceAll(/^["']|["']$/g, '')];
	return typed.map(filePath => resolveUserPath(filePath));
}

export const chatCommands: Record<string, ChatCommand> = {
	reply: {
		description: 'Reply to the selected message. Usage: :reply [text]',
		async handler(text, context) {
			const original = getSelected(context);
			if (!original) {
				return {
					notDone: 'Select the message to reply to first: press Tab, then r.',
				};
			}

			if (!text) return 'Usage: :reply <text>';
			context.clearSelection();
			await context.onReply?.(text, original);
			return;
		},
	},
	react: {
		description:
			'React to the selected message. Usage: :react [emoji|:emoji_name:]',
		async handler(argument, context) {
			let emojiInput = expandEmoticons(argument) || '❤️';

			const messageToReactTo = getSelected(context);
			if (!messageToReactTo) return selectFirstMessage;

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

			await context.hub.sendReaction(
				context.thread.id,
				messageToReactTo.id,
				emojiInput,
			);
			context.clearSelection();
			return;
		},
	},
	upload: {
		description:
			'Send photos and videos. Usage: :upload [--full] <path> [another path...]',
		async handler(argument, {onUpload}) {
			const full = /^--full(?:\s|$)/.test(argument);
			const files = full ? argument.slice(6).trimStart() : argument;
			if (!files) return 'Usage: :upload <path-to-file>';

			// Also looking for the files takes time: what is written next waits
			await onUpload?.(async () => {
				const paths = await getPaths(files);
				const media: MediaToSend[] = [];
				for (const filePath of paths) {
					// eslint-disable-next-line no-await-in-loop -- each takes a lot of memory
					media.push(await readMedia(filePath, full ? 'full' : 'standard'));
				}

				return media;
			});
			return;
		},
	},
	unsend: {
		description: 'Unsend the selected message. Usage: :unsend',
		async handler(_argument, context) {
			const messageToUnsend = getSelected(context);
			if (!messageToUnsend) return selectFirstMessage;
			if (!messageToUnsend.isOutgoing) {
				return 'You can only unsend your own messages.';
			}

			await context.hub.unsend(context.thread.id, messageToUnsend.id);
			context.onUnsent?.(messageToUnsend);
			context.clearSelection();
			return;
		},
	},
	videocall: {
		description:
			'Open video call controls and confirm before calling. Usage: :videocall',
		handler(argument, context) {
			const {hub, thread, onVideoCall} = context;
			if (argument)
				return {notDone: 'Use :videocall in the chat you want to call'};
			const plan = hub.videoCall(thread.id);
			if (!plan || !onVideoCall)
				return 'Video calls are unavailable for this chat';
			onVideoCall(plan);
			return;
		},
	},
	view: {
		description:
			'Use :view [number] to open a photo, sticker, video or reel, or to play a voice message',
		isQuiet: true,
		async handler(number, context) {
			const {messages, viewNumbers, onOpenMessage} = context;
			const settings = getChatSettings();
			const viewable = messages.filter(message =>
				isViewable(message, settings),
			);
			const selected = getSelected(context);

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

			context.clearSelection();
			return onOpenMessage(target);
		},
	},
	check: {
		description: 'Reload recent messages to check for gaps. Usage: :check',
		isQuiet: true,
		async handler(argument, {isReady, onCheck}) {
			if (argument) return 'Usage: :check';
			if (!isReady || !onCheck) return notLoadedMessage;
			return onCheck();
		},
	},
	help: {
		description: 'Show keyboard shortcuts and commands. Usage: :help',
		isQuiet: true,
		handler(_argument, {onOpenHelp}) {
			onOpenHelp?.();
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
		async handler(_argument, {hub, thread, onAccepted}) {
			if (!thread.isRequest) return 'This chat is not a message request.';
			await hub.acceptRequest(thread.id);
			onAccepted?.(thread);
			return 'Request accepted: the chat is now in your inbox.';
		},
	},
	download: {
		description:
			'Use :download [path] to save the selected photo, sticker, video or file without overwriting existing files',
		isQuiet: true,
		async handler(typed, context) {
			const message = getSelected(context);
			if (!message) return selectFirstMessage;
			const found = getFile(message);
			if (!found)
				return 'Only photos, stickers, videos and files can be saved.';
			const {file, name, extension} = found;
			if (!file) return 'This media is no longer available.';
			if (isOwnRef(file.ref)) return 'Just sent: it can be saved in a moment.';

			const filePath = typed
				? resolveUserPath(typed.replace(/^(["'])(.*)\1$/, '$2'))
				: path.join(ConfigManager.getInstance().getDownloadDir(), name);
			const data = await readAll(context.hub.download(file));
			const suffix =
				message.itemType === 'media' && message.media.isSticker
					? await stickerExtension(data)
					: extension;
			const target = path.extname(filePath) ? filePath : `${filePath}${suffix}`;
			await fs.mkdir(path.dirname(target), {recursive: true});
			try {
				await fs.writeFile(target, data, {flag: 'wx', mode: 0o600});
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
				return `Already there: ${target}`;
			}

			context.clearSelection();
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
	isSettings(text) ||
	(text.startsWith(':') &&
		!text.startsWith('::') &&
		!startsWithEmojiName(text) &&
		!startsWithEmoticon(text));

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
