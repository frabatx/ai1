import type {Service} from '../services.js';
import {hasSavedAccount} from './account-store.js';
import {WhatsAppClient} from './client.js';
import {whatsapp, whatsappSettings} from './settings.js';

async function open(): Promise<WhatsAppClient> {
	const client = new WhatsAppClient();
	await client.open();
	return client;
}

export const whatsappService: Service = {
	info: whatsapp,
	settings: whatsappSettings,
	isLoggedIn: hasSavedAccount,
	open,
};
