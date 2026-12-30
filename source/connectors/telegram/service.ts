import type {Service} from '../services.js';
import {TelegramClient} from './client.js';
import {SessionStore} from './session.js';
import {telegram, telegramSettings} from './settings.js';

async function open(): Promise<TelegramClient> {
	const session = await new SessionStore().read();
	if (!session) {
		throw new Error(
			'Nobody is logged in to Telegram. Log in with: ai1 login telegram',
		);
	}

	const client = new TelegramClient(session);
	await client.open();
	return client;
}

export const telegramService: Service = {
	info: telegram,
	settings: telegramSettings,
	isLoggedIn: async () => new SessionStore().exists(),
	open,
};
