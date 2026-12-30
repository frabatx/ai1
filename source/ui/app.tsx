import React from 'react';
import type {Connector} from '../chat/connector.js';
import AltScreen from './components/alt-screen.js';
import {ConnectorContext} from './context/connector-context.js';
import {MouseProvider} from './context/mouse-context.js';
import ChatView from './views/chat-view.js';

/** The whole screen of the app, with the chats of a service. */
export default function App({connector}: {readonly connector: Connector}) {
	return (
		<AltScreen>
			<MouseProvider>
				<ConnectorContext.Provider value={connector}>
					<ChatView />
				</ConnectorContext.Provider>
			</MouseProvider>
		</AltScreen>
	);
}
