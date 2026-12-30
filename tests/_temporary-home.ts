import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

// Import this first in the tests that change the settings: they are written in
// the config file, and the real one must never be touched
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-test-'));
process.env['HOME'] = home;
process.env['XDG_CONFIG_HOME'] = path.join(home, 'config');
process.once('exit', () => {
	fs.rmSync(home, {recursive: true, force: true});
});

export const configFile = path.join(
	home,
	'config/instagram-cli/config.ts.yaml',
);
