/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import fs from 'node:fs';
import {globalAgent} from 'node:https';
import process from 'node:process';
import tls, {type PeerCertificate} from 'node:tls';
import test from 'ava';
import {configFile} from './_temporary-home.js';

const {ConfigManager} = await import('../source/config.js');
const {parseMessageItem} =
	await import('../source/connectors/instagram/message-parser.js');
const {
	checkServer,
	describeServers,
	explainUntrustedServer,
	getVerifiedServers,
	isConnectionStrict,
	isUntrustedServerError,
	secureConnections,
	untrustedServerMessage,
} = await import('../source/connectors/instagram/secure-connections.js');

const certificate = (owner: string, host = 'i.instagram.com') =>
	({
		subject: {O: owner, CN: host},
		issuer: {O: 'DigiCert Inc'},
		subjectaltname: `DNS:${host}`,
	}) as unknown as PeerCertificate;
const meta = certificate('Meta Platforms, Inc.');

test.before(async () => {
	await ConfigManager.getInstance().initialize();
});

test.serial('only the servers that belong to Meta are accepted', t => {
	t.is(checkServer('i.instagram.com', meta), undefined);
	t.is(checkServer('scontent-mxp1-1.cdninstagram.com', meta), undefined);
	t.is(checkServer('edge-mqtt.facebook.com', meta), undefined);

	// A real certificate for the right name, given to someone else
	t.like(checkServer('i.instagram.com', certificate('Someone Else')), {
		code: 'ERR_WRONG_CERTIFICATE_OWNER',
	});
	// The names of the free certificates say nothing about the owner
	t.truthy(checkServer('i.instagram.com', certificate(undefined!)));

	for (const host of [
		'example.com',
		'instagram.com.bad.example',
		'badinstagram.com',
		'127.0.0.1',
		'',
	]) {
		t.like(checkServer(host, meta), {code: 'ERR_UNKNOWN_SERVER'});
	}
});

test.serial('GIFs are the only exception, when asked for', async t => {
	const host = 'media1.giphy.com';
	const giphy = certificate('Giphy, Inc.', host);
	t.truthy(checkServer(host, giphy));
	await ConfigManager.getInstance().set('instagram.gifs', true);
	t.true(fs.readFileSync(configFile, 'utf8').includes('gifs: true'));
	t.is(checkServer(host, giphy), undefined);
	await ConfigManager.getInstance().set('instagram.gifs', false);
	// It is not a server of Instagram, so it is not listed as one
	t.false(getVerifiedServers().some(server => server.host === host));
});

test.serial('GIFs stay closed until someone asks for them', async t => {
	const url = 'https://media1.giphy.com/a.gif';
	const parse = () =>
		parseMessageItem(
			{
				item_id: '1',
				user_id: 1002,
				timestamp: '1700000000000000',
				item_type: 'animated_media',
				animated_media: {images: {fixed_height: {url, width: '20'}}},
			} as any,
			'thread',
			{userCache: new Map([['1002', 'bob']]), currentUserId: '1001'},
		);
	t.like(parse(), {itemType: 'placeholder'});
	t.false(JSON.stringify(parse()).includes('giphy.com'));

	await ConfigManager.getInstance().set('instagram.gifs', true);
	t.like(parse(), {
		itemType: 'media',
		media: {photos: [{ref: url}]},
	});
	await ConfigManager.getInstance().set('instagram.gifs', false);
});

test.serial(
	'Instagram stickers follow the same host checks as photos and GIFs',
	async t => {
		const parse = (webp: string, still?: string) =>
			parseMessageItem(
				{
					item_id: '2',
					user_id: 1002,
					timestamp: '1700000000000000',
					item_type: 'animated_media',
					animated_media: {
						is_sticker: '1',
						images: {fixed_height: {webp}, fixed_height_still: {url: still}},
					},
				} as any,
				'thread',
				{userCache: new Map([['1002', 'bob']]), currentUserId: '1001'},
			);
		const giphy = 'https://media1.giphy.com/cat.webp';
		const local = 'https://scontent.cdninstagram.com/b.webp';
		t.like(parse(giphy), {
			itemType: 'placeholder',
			text: '[Sticker] Turn on GIFs in :settings to see it',
		});
		t.false(JSON.stringify(parse(giphy)).includes('giphy.com'));
		t.like(parse(local), {media: {isSticker: true, photos: [{ref: local}]}});
		t.like(parse(giphy, local), {
			media: {isSticker: true, photos: [{ref: local}]},
		});
		t.false(JSON.stringify(parse(giphy, local)).includes('giphy.com'));
		t.like(parse('https://giphy.com.example/track.webp'), {
			itemType: 'placeholder',
			text: 'Sticker',
		});
		await ConfigManager.getInstance().set('instagram.gifs', true);
		try {
			t.like(parse(giphy), {media: {isSticker: true, photos: [{ref: giphy}]}});
			t.false(
				JSON.stringify(parse('https://giphy.com.example/track.webp')).includes(
					'track.webp',
				),
			);
		} finally {
			await ConfigManager.getInstance().set('instagram.gifs', false);
		}
	},
);

test.serial('every connection of the app goes through the checks', async t => {
	process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
	secureConnections({isStrict: false});
	t.is(process.env['NODE_TLS_REJECT_UNAUTHORIZED'], undefined);
	t.is(tls.DEFAULT_MIN_VERSION, 'TLSv1.2');
	t.false(isConnectionStrict());

	// As with NODE_USE_ENV_PROXY=1, that is read before the app starts
	const agent = globalAgent.options as {proxyEnv?: Record<string, string>};
	const {proxyEnv} = agent;
	agent.proxyEnv = {https_proxy: 'http://127.0.0.1:9'};
	t.throws(
		() => {
			secureConnections({isStrict: false});
		},
		{message: /told to send everything through a proxy/},
	);
	agent.proxyEnv = {HTTPS_PROXY: '', HOME: '/'};
	secureConnections({isStrict: false});
	agent.proxyEnv = proxyEnv;

	// Older versions of Node cannot leave out the certificates of the computer
	const {setDefaultCACertificates} = tls;
	Object.assign(tls, {setDefaultCACertificates: undefined});
	t.throws(
		() => {
			secureConnections({isStrict: true});
		},
		{message: /need Node.js 22.19/},
	);
	t.false(isConnectionStrict());
	Object.assign(tls, {setDefaultCACertificates});

	const asked: unknown[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		asked.push([input, init?.redirect]);
		return new Response('ok');
	};

	t.teardown(() => {
		globalThis.fetch = originalFetch;
	});
	secureConnections({isStrict: true});
	t.true(isConnectionStrict());

	await fetch('https://scontent.cdninstagram.com/a.jpg');
	for (const address of [
		'http://scontent.cdninstagram.com/a.jpg',
		'https://example.com/a.jpg',
		'https://media1.giphy.com/a.gif',
	]) {
		// eslint-disable-next-line no-await-in-loop -- one at a time
		await t.throwsAsync(fetch(address), {code: 'ERR_UNKNOWN_SERVER'});
	}

	// Refused before asking, and nobody else is asked in its place
	t.deepEqual(asked, [['https://scontent.cdninstagram.com/a.jpg', 'error']]);
	t.is(tls.checkServerIdentity('i.instagram.com', meta), undefined);
	// Meta's certificate, but for another name
	t.like(tls.checkServerIdentity('b.i.instagram.com', meta), {
		code: 'ERR_TLS_CERT_ALTNAME_INVALID',
	});
	t.truthy(
		tls.checkServerIdentity('i.instagram.com', certificate('Someone Else')),
	);

	// Not the ones added to this computer
	t.is(tls.getCACertificates('default').length, tls.rootCertificates.length);
});

test('a refusal is told in plain words', async t => {
	const refused = Object.assign(new Error('x'), {
		code: 'SELF_SIGNED_CERT_IN_CHAIN',
	});
	const wrapped = new TypeError('fetch failed', {cause: refused});
	t.true(isUntrustedServerError(refused));
	t.true(isUntrustedServerError(wrapped));
	t.false(isUntrustedServerError(new Error('ECONNRESET')));
	t.false(isUntrustedServerError(undefined));

	await t.throwsAsync(
		explainUntrustedServer(async () => {
			throw wrapped;
		}),
		{message: untrustedServerMessage},
	);
	await t.throwsAsync(
		explainUntrustedServer(async () => {
			throw checkServer('i.instagram.com', certificate('Someone Else'))!;
		}),
		{message: /not one of Meta/},
	);
	const other = new Error('no network');
	const error = await t.throwsAsync(
		explainUntrustedServer(async () => {
			throw other;
		}),
	);
	t.is(error, other);
	t.is(await explainUntrustedServer(async () => 1), 1);
});

test('the servers are listed with who they belong to', t => {
	t.is(describeServers([]), 'no server reached yet');
	const servers = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => ({
		host: `${name}.instagram.com`,
		owner: 'Meta Platforms, Inc.',
		issuer: 'DigiCert Inc',
	}));
	t.is(
		describeServers(servers.slice(0, 1)),
		'a.instagram.com. They belong to Meta Platforms, Inc., says DigiCert Inc',
	);
	t.true(describeServers(servers).includes('d.instagram.com, 2 more.'));
});
