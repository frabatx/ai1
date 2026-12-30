import process from 'node:process';
import React from 'react';
import {Alert} from '@inkjs/ui';
import {openServices} from '../connectors/open-services.js';
import {services, type Service} from '../connectors/services.js';
import App from '../ui/app.js';
import {useTask} from '../ui/hooks/use-task.js';

export const description = 'Open your chats';

/** Those someone has logged in to */
async function findServices(): Promise<Service[]> {
	const logins = await Promise.all(
		services.map(async service => service.isLoggedIn()),
	);
	const found = services.filter((_, index) => logins[index]);
	if (found.length === 0) {
		const commands = services.map(({info}) => `ai1 login ${info.id}`);
		throw new Error(`Log in first, with: ${commands.join(' or ')}`);
	}

	return found;
}

/** The screen of the app disappears with all that is on it: this stays. */
function tellAfterClosing(reason: string): void {
	process.exitCode = 1;
	process.once('exit', () => {
		process.stderr.write(`${reason}\n`);
	});
}

export default function Index() {
	const {result: found, error} = useTask(findServices);
	if (error) return <Alert variant="error">{error}</Alert>;
	return (
		found && (
			<App open={async () => openServices(found)} onFailed={tellAfterClosing} />
		)
	);
}
