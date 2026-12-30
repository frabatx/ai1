#!/usr/bin/env node
import {dirname} from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';
import {readPackageUp} from 'read-package-up';
import Pastel from 'pastel';
import {ConfigManager} from './config.js';
import {getErrorText} from './utils/error-text.js';
import {initializeLogger} from './utils/logger.js';
import {secureConnections} from './utils/secure-connections.js';

// Initialize logger as early as possible
await initializeLogger();

// Before anything can open a connection. The settings open none, and are how to
// turn these checks off
if (process.argv[2] !== 'config') {
	try {
		secureConnections({
			isStrict: ConfigManager.getInstance().get<boolean>(
				'advanced.strictConnection',
				true,
			),
		});
	} catch (error) {
		process.stderr.write(`${getErrorText(error)}\n`);
		process.exit(1);
	}
}

// This is needed to get the correct path in ES modules
// In order to find the correct nearest package.json
// Pastel's default doesn't work when running globally where pwd is not the code path
const scriptDir = dirname(fileURLToPath(import.meta.url));
const package_ = await readPackageUp({cwd: scriptDir});

const app = new Pastel({
	importMeta: import.meta,
	name: 'instagram-cli',
	version: package_?.packageJson.version,
	description: package_?.packageJson.description,
});

try {
	await app.run();
} catch {
	process.exit(1);
}
