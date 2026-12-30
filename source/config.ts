import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import yaml from 'js-yaml';
import {expandTilde} from './utils/path-utils.js';

const APP_NAME = 'ai1';

export type Paths = {
	readonly configFile: string;
	readonly dataDir: string;
	readonly logsDir: string;
};

/** Where the app keeps its files, following the XDG specification. */
export function getDefaultPaths(
	env: NodeJS.ProcessEnv = process.env,
	home: string = os.homedir(),
): Paths {
	// An unset, empty or relative variable means the default
	const getBase = (name: string, ...fallback: string[]) => {
		const value = env[name] ?? '';
		const base = path.isAbsolute(value) ? value : path.join(home, ...fallback);
		return path.join(base, APP_NAME);
	};

	return {
		configFile: path.join(getBase('XDG_CONFIG_HOME', '.config'), 'config.yaml'),
		dataDir: getBase('XDG_DATA_HOME', '.local', 'share'),
		logsDir: path.join(getBase('XDG_STATE_HOME', '.local', 'state'), 'logs'),
	};
}

type Section = Record<string, unknown>;

const isSection = (value: unknown): value is Section =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What the user has changed, by section, as in `chat.previews`. The defaults are
 * not written: who asks for something says what it is when it was never set.
 */
export class ConfigManager {
	public static getInstance(): ConfigManager {
		ConfigManager.instance ??= new ConfigManager();
		return ConfigManager.instance;
	}

	private static instance: ConfigManager | undefined;
	private readonly paths = getDefaultPaths();
	private sections = new Map<string, Section>();
	private pendingSave: Promise<void> = Promise.resolve();

	private constructor() {
		// Only one, or two could write over each other
	}

	/** Reads the file, or throws if it is there but cannot be understood. */
	public async initialize(): Promise<void> {
		const {configFile} = this.paths;
		let content: unknown;
		try {
			content = yaml.load(await fs.readFile(configFile, 'utf8')) ?? {};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
			// Going on would write over what is there at the first change
			const {message} = error as Error;
			throw new Error(`Cannot read ${configFile}: ${message}`, {cause: error});
		}

		if (!isSection(content)) {
			throw new Error(`Cannot read ${configFile}: there are no settings in it`);
		}

		this.sections = new Map(
			Object.entries(content).filter((entry): entry is [string, Section] =>
				isSection(entry[1]),
			),
		);
	}

	public get<T>(key: string, fallback: T): T {
		const [section, name] = this.split(key);
		const values = this.sections.get(section) ?? {};
		return Object.hasOwn(values, name) ? (values[name] as T) : fallback;
	}

	/** Changes a setting at once, and then in the file; `undefined` forgets it. */
	public async set(key: string, value: unknown): Promise<void> {
		const [section, name] = this.split(key);
		const {[name]: _old, ...others} = this.sections.get(section) ?? {};
		this.sections.set(
			section,
			value === undefined ? others : {...others, [name]: value},
		);
		await this.save();
	}

	/** Sessions, downloads and whatever else must outlive the app */
	public getDataDir(): string {
		return this.getDirectory('advanced.dataDir', this.paths.dataDir);
	}

	public getLogsDir(): string {
		return this.getDirectory('advanced.logsDir', this.paths.logsDir);
	}

	public getDownloadDir(): string {
		return this.getDirectory(
			'advanced.downloadDir',
			path.join(this.getDataDir(), 'downloads'),
		);
	}

	private getDirectory(key: string, fallback: string): string {
		const chosen = this.get<string | undefined>(key, undefined);
		return chosen ? path.resolve(expandTilde(chosen)) : fallback;
	}

	private split(key: string): [section: string, name: string] {
		const [section, name, ...rest] = key.split('.');
		if (!section || !name || rest.length > 0) {
			throw new Error(`"${key}" is not a setting: use section.name`);
		}

		return [section, name];
	}

	private async save(): Promise<void> {
		// One write at a time, or quick changes could mix in the file
		const saving = this.pendingSave.then(async () => {
			const {configFile} = this.paths;
			await fs.mkdir(path.dirname(configFile), {recursive: true, mode: 0o700});
			const sections = [...this.sections].filter(
				([, values]) => Object.keys(values).length > 0,
			);
			await fs.writeFile(configFile, yaml.dump(Object.fromEntries(sections)), {
				mode: 0o600,
			});
		});
		this.pendingSave = saving.catch(() => undefined);
		return saving;
	}
}
