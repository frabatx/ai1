import React from 'react';
import {render} from 'ink';
import {ConfigManager} from '../config.js';
import App from '../ui/app.js';
import {DemoConnector} from './demo-connector.js';

// The settings are the real ones, to try them. Nothing else is read or kept
await ConfigManager.getInstance().initialize();
render(<App open={async () => new DemoConnector()} />);
