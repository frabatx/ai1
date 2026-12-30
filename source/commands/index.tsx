import React from 'react';
import {Text} from 'ink';
import {Alert} from '@inkjs/ui';
import {openInstagram} from '../connectors/instagram/open.js';
import App from '../ui/app.js';
import {useTask} from '../ui/hooks/use-task.js';

export const description = 'Open your chats';

export default function Index() {
	const {result: connector, error} = useTask(openInstagram);
	if (error) return <Alert variant="error">{error}</Alert>;
	if (!connector) return <Text>Opening your chats...</Text>;
	return <App connector={connector} />;
}
