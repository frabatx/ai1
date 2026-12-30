import fs from 'node:fs/promises';
import path from 'node:path';
import {ConfigManager} from '../config.js';

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export type LogEntry = {
	readonly level: LogLevel;
	readonly timestamp: string;
	readonly message: string;
	readonly context?: string;
	readonly stack?: string;
};

const MAX_BUFFER_SIZE = 1000;
// Enough to look into a problem, without a diary of who uses the app
const MAX_AGE_MS = 14 * 24 * 60 * 60_000;
const FILE_NAME = /^session-[\w-]+\.log$/;

/** Takes what people search for, and keys, out of the addresses. */
export const hideSearches = (text: string): string =>
	text.replaceAll(/((?:\/api\/v\d|https?:\/)\/[^\s?"']*)\?[^\s"']+/g, '$1?...');

/** Takes out of the addresses which chat, message or person they are about. */
export const hideIds = (text: string): string =>
	text
		.replaceAll(
			/(\/(?:friendships|items|media|threads|users?|visual_threads)\/)(?=[^\s/?"']*\d)[^\s/?"']+/g,
			'$1#',
		)
		.replaceAll(/(\/users\/)[^\s/?"']+(\/usernameinfo)/g, '$1#$2');

const hidePrivate = (text: string) => hideIds(hideSearches(text));

const formatEntry = ({level, timestamp, message, context, stack}: LogEntry) =>
	`${timestamp} ${level.toUpperCase()}${context ? ` [${context}]` : ''}: ${message}\n${stack ? `${stack}\n` : ''}`;

async function deleteOldLogs(directory: string): Promise<void> {
	const names = await fs.readdir(directory);
	await Promise.all(
		names
			.filter(name => FILE_NAME.test(name))
			.map(async name => {
				const filePath = path.join(directory, name);
				const {mtimeMs} = await fs.stat(filePath);
				if (Date.now() - mtimeMs > MAX_AGE_MS) await fs.rm(filePath);
			}),
	);
}

class Logger {
	/** Nothing is written before initialize() */
	private filePath = '';
	private readonly buffer: LogEntry[] = [];
	private readonly listeners = new Set<(entry: LogEntry) => void>();

	async initialize(): Promise<void> {
		if (this.filePath) return;

		try {
			const directory = ConfigManager.getInstance().getLogsDir();
			await fs.mkdir(directory, {recursive: true, mode: 0o700});
			// One for each hour: 2026-01-31_09
			const hour = new Date().toISOString().slice(0, 13).replace('T', '_');
			this.filePath = path.join(directory, `session-${hour}.log`);
			await deleteOldLogs(directory);
		} catch {
			// The app works without logs too
		}
	}

	onLog(listener: (entry: LogEntry) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	log(
		level: LogLevel,
		message: string,
		context?: string,
		error?: unknown,
	): void {
		const stack =
			error instanceof Error
				? error.stack
				: error === undefined
					? undefined
					: JSON.stringify(error);
		const entry = {
			level,
			timestamp: new Date().toISOString(),
			message: hidePrivate(message),
			context,
			stack: stack && hidePrivate(stack),
		};
		this.buffer.push(entry);
		if (this.buffer.length > MAX_BUFFER_SIZE) this.buffer.shift();
		for (const listener of this.listeners) listener(entry);
		void this.write(entry);
	}

	getLogFilePath(): string {
		return this.filePath;
	}

	getBufferedLogs(): LogEntry[] {
		return [...this.buffer];
	}

	private async write(entry: LogEntry): Promise<void> {
		if (!this.filePath) return;
		try {
			await fs.appendFile(this.filePath, formatEntry(entry), {mode: 0o600});
		} catch {
			// Nobody to tell it to
		}
	}
}

const logger = new Logger();

export const getLogger = () => logger;

export const createContextualLogger = (context: string) => ({
	error(message: string, error?: unknown) {
		logger.log('error', message, context, error);
	},
	warn(message: string) {
		logger.log('warn', message, context);
	},
	info(message: string) {
		logger.log('info', message, context);
	},
	debug(message: string) {
		logger.log('debug', message, context);
	},
});
