import React, {useEffect, useRef, useState} from 'react';
import {useApp, useInput} from 'ink';
import {InkPictureProvider} from 'ink-picture';
import type {Connector} from '../chat/connector.js';
import {getErrorText} from '../utils/error-text.js';
import AltScreen from './components/alt-screen.js';
import StartScreen from './components/start-screen.js';
import {ConnectorContext} from './context/connector-context.js';
import {MouseProvider} from './context/mouse-context.js';
import ChatView from './views/chat-view.js';

type AppProperties = {
	/** Opens the chats, while the first screen says what is happening */
	readonly open: () => Promise<Connector>;
	/** Called with the reason when they cannot be opened: the app is closing */
	readonly onFailed?: (reason: string) => void;
};

/** The first screen, that can already be left */
function Opening() {
	const {exit} = useApp();
	useInput((input, key) => {
		if (input === 'q' || (key.ctrl && input === 'c')) exit();
	});
	return <StartScreen text="Connecting..." />;
}

/** The whole screen of the app, from when it starts to when it is left. */
export default function App({open, onFailed}: AppProperties) {
	const {exit} = useApp();
	const [connector, setConnector] = useState<Connector | undefined>(undefined);
	const startRef = useRef({open, onFailed});

	useEffect(() => {
		let isLeft = false;
		const start = async () => {
			try {
				const opened = await startRef.current.open();
				if (isLeft) await opened.close();
				else setConnector(opened);
			} catch (error) {
				if (isLeft) return;
				startRef.current.onFailed?.(getErrorText(error));
				exit();
			}
		};

		void start();
		return () => {
			isLeft = true;
		};
	}, [exit]);

	// The provider asks the terminal what it can show, with the screen empty
	// meanwhile: it stays there while other things come and go
	return (
		<AltScreen>
			<InkPictureProvider>
				<MouseProvider>
					{connector ? (
						<ConnectorContext.Provider value={connector}>
							<ChatView />
						</ConnectorContext.Provider>
					) : (
						<Opening />
					)}
				</MouseProvider>
			</InkPictureProvider>
		</AltScreen>
	);
}
