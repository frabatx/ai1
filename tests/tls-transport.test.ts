/* eslint-disable @typescript-eslint/no-unsafe-call */

import {createRequire} from 'node:module';
import net, {type AddressInfo} from 'node:net';
import test from 'ava';

type Transport = {connect: () => Promise<void>; active: boolean};
type Options = {host: string; port: number};

// These cover patches/mqtts: without it, both errors end the whole process
const requireFromLibrary = createRequire(import.meta.resolve('instagram_mqtt'));
const {TlsTransport} = requireFromLibrary('mqtts') as {
	TlsTransport: new (options: Options) => Transport;
};

test('a refused connection is an ordinary error', async t => {
	const transport = new TlsTransport({host: '127.0.0.1', port: 1});
	await t.throwsAsync(transport.connect(), {code: 'ECONNREFUSED'});
	t.false(transport.active);
});

test('a connection closed halfway is an ordinary error', async t => {
	const server = net.createServer(socket => {
		socket.destroy();
	});
	await new Promise<void>(resolve => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const {port} = server.address() as AddressInfo;
	const transport = new TlsTransport({host: '127.0.0.1', port});
	await t.throwsAsync(transport.connect());
	t.false(transport.active);
	server.close();
});
