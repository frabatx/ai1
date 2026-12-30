import React from 'react';
import {Text} from 'ink';
import {Alert} from '@inkjs/ui';
import type {Connector} from '../chat/connector.js';
import {services} from '../connectors/services.js';
import App from '../ui/app.js';
import {useTask} from '../ui/hooks/use-task.js';

export const description = 'Open your chats';

async function openChats(): Promise<Connector> {
	const logins = await Promise.all(
		services.map(async service => service.isLoggedIn()),
	);
	const service = services.find((_, index) => logins[index]);
	if (!service) {
		const commands = services.map(({info}) => `ai1 login ${info.id}`);
		throw new Error(`Log in first, with: ${commands.join(' or ')}`);
	}

	return service.open();
}

export default function Index() {
	const {result: connector, error} = useTask(openChats);
	if (error) return <Alert variant="error">{error}</Alert>;
	if (!connector) return <Text>Opening your chats...</Text>;
	return <App connector={connector} />;
}
