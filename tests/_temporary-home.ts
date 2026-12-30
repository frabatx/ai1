import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

// Import this first in the tests that change the settings or keep something: the
// real files, and the real Keychain, must never be touched
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai1-test-'));
process.env['HOME'] = home;
if (process.platform === 'win32') process.env['USERPROFILE'] = home;
process.env['XDG_CONFIG_HOME'] = path.join(home, 'config');
process.env['XDG_DATA_HOME'] = path.join(home, 'data');
process.env['XDG_STATE_HOME'] = path.join(home, 'state');
process.env['AI1_KEY_FILE'] = path.join(home, 'key');
process.once('exit', () => {
	fs.rmSync(home, {recursive: true, force: true});
});

export const configFile = path.join(home, 'config/ai1/config.yaml');
export const dataDir = path.join(home, 'data/ai1');
