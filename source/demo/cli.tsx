import React from 'react';
import {render} from 'ink';
import {ConfigManager} from '../config.js';
import {Hub} from '../chat/hub.js';
import App from '../ui/app.js';
import {DemoConnector, demo} from './demo-connector.js';

// The settings are the real ones, to try them. Nothing else is read or kept
await ConfigManager.getInstance().initialize();
const connector = new DemoConnector();
render(<App open={async () => new Hub([{info: demo, connector}])} />);
