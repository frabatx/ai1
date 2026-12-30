import process from 'node:process';
import {WindowLock} from '../source/connectors/whatsapp/window-lock.js';
import {withLock} from '../source/storage/with-lock.js';

// Another program that takes a place, and keeps it until it is closed
const [kind, filePath = ''] = process.argv.slice(2);
const keep = async () => {
	process.send!('taken');
	await new Promise(resolve => {
		setTimeout(resolve, 60_000);
	});
};

if (kind === 'window') {
	await new WindowLock(filePath).take();
	await keep();
} else {
	await withLock(filePath, keep);
}
