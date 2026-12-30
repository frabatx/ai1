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
