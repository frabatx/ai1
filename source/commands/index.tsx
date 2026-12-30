import process from 'node:process';
import React from 'react';
import {Alert} from '@inkjs/ui';
import {services, type Service} from '../connectors/services.js';
import App from '../ui/app.js';
import {useTask} from '../ui/hooks/use-task.js';

export const description = 'Open your chats';

async function findService(): Promise<Service> {
	const logins = await Promise.all(
		services.map(async service => service.isLoggedIn()),
	);
	const service = services.find((_, index) => logins[index]);
	if (!service) {
		const commands = services.map(({info}) => `ai1 login ${info.id}`);
		throw new Error(`Log in first, with: ${commands.join(' or ')}`);
	}

	return service;
}

/** The screen of the app disappears with all that is on it: this stays. */
function tellAfterClosing(reason: string): void {
	process.exitCode = 1;
	process.once('exit', () => {
		process.stderr.write(`${reason}\n`);
	});
}

export default function Index() {
	const {result: service, error} = useTask(findService);
	if (error) return <Alert variant="error">{error}</Alert>;
	return service && <App open={service.open} onFailed={tellAfterClosing} />;
}
