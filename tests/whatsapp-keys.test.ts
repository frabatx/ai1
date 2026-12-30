/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */

import test from 'ava';
import type {AuthenticationCreds} from 'baileys';
import type {SavedAccount} from '../source/connectors/whatsapp/protocol.js';
import {makeAccount, openEngine, settle} from './_whatsapp.js';

const own = {id: '15550100000:7@s.whatsapp.net', lid: '900000000000:7@lid'};
const secrets = {
	name: 'Made Up Owner',
	notify: 'Owner on the phone',
	username: 'made.up.owner',
	verifiedName: 'Owner and sons',
	status: 'At the seaside',
	imgUrl: 'https://pps.whatsapp.net/made-up',
};

/** Whether the file would say who it is, other than with their number */
const findSecrets = ({credentials}: Pick<SavedAccount, 'credentials'>) =>
	Object.values(secrets).filter(secret => credentials.includes(secret));

test('who the user is, is not kept: only what WhatsApp needs to let them in', async t => {
	const first = await openEngine();
	const getCreds = (opened: typeof first) =>
		opened.getSocket().options.auth.creds;
	const tellName = async (opened: typeof first) => {
		// As the library does: it changes its own, and then it says so
		Object.assign(getCreds(opened), {
			me: {...own, ...secrets},
			platform: 'made-up-phone',
		});
		opened.getSocket().emit('creds.update', {});
		await settle();
		return opened.saved.findLast(({credentials}) => credentials)!.credentials!;
	};

	const credentials = await tellName(first);
	t.deepEqual(findSecrets({credentials}), []);
	t.false(credentials.includes('made-up-phone'));

	// The same once it is opened again, with all that is needed to get in
	const account = {...(await makeAccount()), credentials};
	const again = await openEngine({account});
	const read = getCreds(again);
	t.deepEqual<unknown, unknown>(read.me, own);
	const before: Partial<AuthenticationCreds> = {...getCreds(first)};
	delete before.me;
	delete before.platform;
	t.deepEqual<unknown, unknown>(
		{...read, me: undefined},
		{
			...before,
			me: undefined,
		},
	);
	t.deepEqual(findSecrets({credentials: await tellName(again)}), []);
});

test('nor is who sent the chats when the computer was linked', async t => {
	const first = await openEngine();
	const {creds} = first.getSocket().options.auth;
	const key = {
		id: 'A',
		remoteJid: own.id,
		fromMe: true,
		remoteJidUsername: secrets.username,
		participantUsername: secrets.username,
		pushName: secrets.name,
	};
	Object.assign(creds, {
		processedHistoryMessages: [
			{key, messageTimestamp: 1},
			{key, messageTimestamp: 2},
		],
	});
	first.getSocket().emit('creds.update', {});
	await settle();
	const {credentials = ''} = first.saved.at(-1)!;
	t.deepEqual(findSecrets({credentials}), []);
	// What it goes on with is as it was
	t.is(creds.processedHistoryMessages[0]!.key.id, 'A');

	// The library only looks at how many there are, to know if it is the first time
	const again = await openEngine({
		account: {...(await makeAccount()), credentials},
	});
	const {processedHistoryMessages} = again.getSocket().options.auth.creds;
	t.is(processedHistoryMessages.length, 2);
});

test('before the phone says yes there is nobody yet', async t => {
	const {getSocket, saved} = await openEngine({isNew: true, isOpen: false});
	getSocket().emit('creds.update', {});
	await settle();
	const {credentials = ''} = saved[0]!;
	const {me} = JSON.parse(credentials) as AuthenticationCreds;
	t.is(me, undefined);
});
