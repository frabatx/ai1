import React from 'react';
import {render} from 'ink';
import {ConfigManager} from '../config.js';
import {Hub} from '../chat/hub.js';
import {services} from '../connectors/services.js';
import App from '../ui/app.js';
import {DemoConnector} from './demo-connector.js';
import {instagramChats, telegramChats, whatsappChats} from './made-up-chats.js';

const chats = {
	instagram: instagramChats,
	telegram: telegramChats,
	whatsapp: whatsappChats,
};

// The settings are the real ones, to try them. Nothing else is read or kept
await ConfigManager.getInstance().initialize();
const members = services.map(({info}) => ({
	info,
	connector: new DemoConnector(info.name, chats[info.id as keyof typeof chats]),
}));
render(<App open={async () => new Hub(members)} />);
