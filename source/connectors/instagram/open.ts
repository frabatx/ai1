import type {Connector} from '../../chat/connector.js';
import {InstagramAccount} from './account.js';
import {InstagramClient} from './client.js';
import {getSavedUsername} from './settings.js';

/** Opens the chats of who has logged in on this computer. */
export async function openInstagram(): Promise<Connector> {
	const account = new InstagramAccount(getSavedUsername());
	const {error} = await account.resume();
	if (error) {
		throw new Error(`${error}. Log in with: ai1 login instagram`);
	}

	const client = new InstagramClient(account);
	await client.open();
	return client;
}
