/* eslint-disable @typescript-eslint/no-unsafe-call */

import type {ExecutionContext} from 'ava';
// eslint-disable-next-line import-x/no-unassigned-import -- it changes the environment
import './_temporary-home.js';

const {InstagramAccount} =
	await import('../source/connectors/instagram/account.js');
const {InstagramClient} =
	await import('../source/connectors/instagram/client.js');

/** An account that never logged in: nothing is asked to Instagram */
export const makeAccount = (username = 'someone') => {
	const account = new InstagramAccount(username);
	const {ig} = account;
	Object.defineProperty(ig.state, 'cookieUserId', {value: '1001'});
	Object.defineProperty(ig.state, 'cookieCsrfToken', {value: 'token'});
	return {account, ig: ig as unknown as Record<string, Record<string, any>>};
};

export const makeClient = () => {
	const {account, ig} = makeAccount();
	return {account, client: new InstagramClient(account), ig};
};

export const CDN = 'https://scontent.cdninstagram.com/';

/** Whoever asks the server of the media finds another one instead */
export const replaceCdn = (t: ExecutionContext, address: string) => {
	const realFetch = globalThis.fetch;
	t.teardown(() => {
		globalThis.fetch = realFetch;
	});
	globalThis.fetch = async (input, init) =>
		realFetch((input as string).replace(CDN, address), init);
};
