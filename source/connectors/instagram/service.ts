import type {Service} from '../services.js';
import {InstagramAccount} from './account.js';
import {InstagramClient} from './client.js';
import {getSavedUsername, instagram, instagramSettings} from './settings.js';

async function open(): Promise<InstagramClient> {
	const account = new InstagramAccount(getSavedUsername());
	const {error} = await account.resume();
	if (error) {
		throw new Error(`${error}. Log in with: ai1 login instagram`);
	}

	const client = new InstagramClient(account);
	await client.open();
	return client;
}

export const instagramService: Service = {
	info: instagram,
	settings: instagramSettings,
	isLoggedIn: () => getSavedUsername() !== undefined,
	open,
};
