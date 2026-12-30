import fs from 'node:fs/promises';
import path from 'node:path';
import {ConfigManager} from '../config.js';
import {describeError} from './error-text.js';

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export type LogEntry = {
	readonly level: LogLevel;
	readonly timestamp: string;
	readonly message: string;
	readonly context?: string;
};

// Enough to look into a problem, without a diary of who uses the app
const MAX_AGE_MS = 14 * 24 * 60 * 60_000;
// The folder can be any: nothing else in it is of the app
const FILE_NAME = /^session-\d{4}(?:-\d\d){2}_\d\d\.log$/;

const formatEntry = ({level, timestamp, message, context}: LogEntry) =>
	`${timestamp} ${level.toUpperCase()}${context ? ` [${context}]` : ''}: ${message}\n`;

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

/**
 * What the app does, for when something goes wrong. Messages are only words of
 * the app: never what people write, who they are, or what a service answers.
 */
class Logger {
	/** Nothing is written before initialize() */
	private filePath = '';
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

	/** Of an error only the kind is written: its message can say who and what */
	log(
		level: LogLevel,
		message: string,
		context?: string,
		error?: unknown,
	): void {
		const entry = {
			level,
			timestamp: new Date().toISOString(),
			message:
				error === undefined ? message : `${message}: ${describeError(error)}`,
			context,
		};
		for (const listener of this.listeners) listener(entry);
		void this.write(entry);
	}

	getLogFilePath(): string {
		return this.filePath;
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

export const createContextualLogger = (context: string) => {
	const at = (level: LogLevel) => (message: string, error?: unknown) => {
		logger.log(level, message, context, error);
	};

	return {
		error: at('error'),
		warn: at('warn'),
		info: at('info'),
		debug: at('debug'),
	};
};
