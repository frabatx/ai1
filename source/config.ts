import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import yaml from 'js-yaml';
import {withLock} from './storage/with-lock.js';
import {readIfThere, writeWhole} from './storage/write-whole.js';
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

type Place = readonly [section: string, name: string];

function find(content: Section, [section, name]: Place): unknown {
	const values = Object.hasOwn(content, section) ? content[section] : undefined;
	return isSection(values) && Object.hasOwn(values, name)
		? values[name]
		: undefined;
}

/** Changes a setting, or forgets it when it is `undefined`. */
function change(
	content: Section,
	[section, name]: Place,
	value: unknown,
): Section {
	const {[section]: old, ...others} = content;
	const {[name]: _old, ...values} = isSection(old) ? old : {};
	if (value !== undefined) values[name] = value;
	return Object.keys(values).length > 0
		? {...others, [section]: values}
		: others;
}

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
	private content: Section = {};
	private pendingSave: Promise<unknown> = Promise.resolve();

	private constructor() {
		// Only one, or two could write over each other
	}

	/** Reads the file, or throws if it is there but cannot be understood. */
	public async initialize(): Promise<void> {
		this.content = await this.read();
	}

	/** Whatever is written there, also by hand: it can be anything. */
	public get(key: string): unknown {
		return find(this.content, this.split(key));
	}

	/**
	 * Changes a setting at once, and then in the file; `undefined` forgets it.
	 *
	 * @returns what was in the file, that another window can have changed
	 */
	public async set(key: string, value: unknown): Promise<unknown> {
		const place = this.split(key);
		this.content = change(this.content, place, value);
		// One at a time, on what is there now: another window can have changed it
		const saving = this.pendingSave.then(async () =>
			withLock(this.paths.configFile, async () => {
				const latest = await this.read();
				const text = yaml.dump(change(latest, place, value));
				await writeWhole(await this.findFile(), text);
				return find(latest, place);
			}),
		);
		this.pendingSave = saving.catch(() => undefined);
		return saving;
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
		const chosen = this.get(key);
		return typeof chosen === 'string' && chosen
			? path.resolve(expandTilde(chosen))
			: fallback;
	}

	private split(key: string): Place {
		const [section, name, ...rest] = key.split('.');
		if (!section || !name || rest.length > 0) {
			throw new Error(`"${key}" is not a setting: use section.name`);
		}

		return [section, name];
	}

	private async read(): Promise<Section> {
		const {configFile} = this.paths;
		// Going on would write over what is there at the first change
		const fail = (reason: string, cause?: unknown) =>
			new Error(`Cannot read ${configFile}: ${reason}`, {cause});
		let content: unknown;
		try {
			const data = await readIfThere(configFile);
			content = data && yaml.load(new TextDecoder().decode(data));
		} catch (error) {
			throw fail((error as Error).message, error);
		}

		content ??= {};
		if (!isSection(content)) throw fail('there are no settings in it');
		return content;
	}

	/** Where it really is, for who keeps it with their other settings. */
	private async findFile(): Promise<string> {
		const {configFile} = this.paths;
		return fs.realpath(configFile).catch(() => configFile);
	}
}
