import {
	BufferJSON,
	initAuthCreds,
	proto,
	type AuthenticationCreds,
	type AuthenticationState,
	type SignalDataSet,
	type SignalDataTypeMap,
	type SignalKeyStore,
} from 'baileys';
import {remember} from '../../../utils/remember.js';
import type {AccountChange, SavedAccount} from '../protocol.js';

type KeyType = keyof SignalDataTypeMap;
type Link = (hidden: string, phone: string) => void;

/**
 * Never on the disk: the first ones say who wrote each message, and starting
 * without the others makes WhatsApp tell all the chats again, with their names
 */
const ONLY_IN_MEMORY = new Set<KeyType>([
	'message-secret',
	'app-state-sync-version',
]);
const MAX_IN_MEMORY = 20_000;

const write = (value: unknown): string =>
	JSON.stringify(value, BufferJSON.replacer);
const read = (text: string): unknown => JSON.parse(text, BufferJSON.reviver);

/**
 * The keys that open the messages, for the library. All of them are in memory,
 * and the app keeps them on the disk: a change is over only once it is there, and
 * only then WhatsApp is told that the message has come.
 */
export class Keys {
	public readonly state: AuthenticationState;
	private readonly kept = new Map<string, string>();
	private readonly temporary = new Map<string, string>();
	private readonly save: (change: AccountChange) => Promise<void>;
	private readonly onLink: Link;

	/** @param onLink - told as soon as the library finds out who has a number */
	constructor(
		account: SavedAccount | undefined,
		save: (change: AccountChange) => Promise<void>,
		onLink: Link = () => {},
	) {
		this.save = save;
		this.onLink = onLink;
		for (const [name, value] of account?.keys ?? []) this.kept.set(name, value);
		this.state = {
			creds: account
				? (read(account.credentials) as AuthenticationCreds)
				: initAuthCreds(),
			keys: this.makeStore(),
		};
	}

	/** @returns once they are on the disk */
	public async saveCredentials(): Promise<void> {
		// The name and the rest of the profile are not needed to get in
		const {me, platform, processedHistoryMessages, ...rest} = this.state.creds;
		const creds = {
			...rest,
			me: me && {id: me.id, lid: me.lid},
			// The library only looks at how many there are: each says who sent it
			processedHistoryMessages: processedHistoryMessages.map(
				({messageTimestamp}) => ({key: {}, messageTimestamp}),
			),
		};
		await this.save({credentials: write(creds)});
	}

	/** Tells who had each number when the app was closed. */
	public tellLinks(): void {
		for (const [name, text] of this.kept) this.tellLink(name, text);
	}

	private tellLink(name: string, text: string): void {
		const [type, user = ''] = name.split('/');
		// Each is there twice, once the other way round
		if (type !== 'lid-mapping' || !/^\d+$/.test(user)) return;
		const hidden = read(text);
		if (typeof hidden !== 'string') return;
		this.onLink(`${hidden}@lid`, `${user}@s.whatsapp.net`);
	}

	private makeStore(): SignalKeyStore {
		return {
			get: async <Type extends KeyType>(type: Type, ids: string[]) => {
				const found: Record<string, SignalDataTypeMap[Type]> = {};
				for (const id of ids) {
					const name = `${type}/${id}`;
					const text = this.kept.get(name) ?? this.temporary.get(name);
					if (text === undefined) continue;
					const value = read(text) as SignalDataTypeMap[Type];
					found[id] =
						type === 'app-state-sync-key'
							? (proto.Message.AppStateSyncKeyData.fromObject(
									value as Record<string, unknown>,
								) as unknown as SignalDataTypeMap[Type])
							: value;
				}

				return found;
			},
			set: async data => this.set(data),
		};
	}

	private async set(data: SignalDataSet): Promise<void> {
		const changes: NonNullable<AccountChange['keys']> = [];
		for (const [type, values] of Object.entries(data)) {
			for (const [id, value] of Object.entries(values ?? {})) {
				const name = `${type}/${id}`;
				const text = value ? write(value) : undefined;
				if (!ONLY_IN_MEMORY.has(type as KeyType)) {
					changes.push([name, text ?? null]);
				} else if (text === undefined) {
					this.temporary.delete(name);
				} else {
					remember(this.temporary, name, text, MAX_IN_MEMORY);
				}
			}
		}

		if (changes.length === 0) return;
		await this.save({keys: changes});
		for (const [name, text] of changes) {
			if (text === null) this.kept.delete(name);
			else this.kept.set(name, text);
			if (text !== null) this.tellLink(name, text);
		}
	}
}
