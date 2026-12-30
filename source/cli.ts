#!/usr/bin/env node
import process from 'node:process';
import Pastel from 'pastel';
import package_ from '../package.json' with {type: 'json'};
import {ConfigManager} from './config.js';
import {captureLibraryLogs} from './connectors/instagram/library-logs.js';
import {secureConnections} from './connectors/instagram/secure-connections.js';
import {isStrictConnectionWanted} from './connectors/instagram/settings.js';
import {getErrorText} from './utils/error-text.js';
import {getLogger} from './utils/logger.js';

try {
	await ConfigManager.getInstance().initialize();
	await getLogger().initialize();
	captureLibraryLogs();
	// Before anything can open a connection. The settings open none, and are how
	// to turn these checks off
	if (process.argv[2] !== 'config') {
		secureConnections({isStrict: isStrictConnectionWanted()});
	}

	const {name, version, description} = package_;
	await new Pastel({
		importMeta: import.meta,
		name,
		version,
		description,
	}).run();
} catch (error) {
	process.stderr.write(`${getErrorText(error)}\n`);
	process.exitCode = 1;
}
