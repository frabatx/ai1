import React from 'react';
import {Text} from 'ink';
import {Alert} from '@inkjs/ui';
import {SessionStore} from '../../connectors/instagram/session.js';
import {
	getSavedUsername,
	saveUsername,
} from '../../connectors/instagram/settings.js';
import {useTask} from '../../ui/hooks/use-task.js';

export const description = 'Remove your Instagram session from this computer';

async function logOut(): Promise<string> {
	const username = getSavedUsername();
	if (!username) throw new Error('Nobody is logged in to Instagram');

	await new SessionStore(username).deleteSession();
	await saveUsername(undefined);
	return `The session of @${username} is no longer on this computer`;
}

export default function LogoutInstagram() {
	const {result, error} = useTask(logOut);
	if (error) return <Alert variant="error">{error}</Alert>;
	if (!result) return <Text>Logging out...</Text>;
	return (
		<>
			<Alert variant="success">{result}</Alert>
			<Text dimColor>
				To end it on Instagram too: Accounts Center, Password and security,
				Where you&apos;re logged in.
			</Text>
		</>
	);
}
