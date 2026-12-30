// Every server of Instagram, from the messages to the photos, is in one of these
const INSTAGRAM_DOMAINS = [
	'instagram.com',
	'cdninstagram.com',
	'facebook.com',
	'fbcdn.net',
	'fbsbx.com',
];
// GIFs are the only thing in a chat that Instagram leaves to someone else
const GIF_DOMAINS = ['giphy.com'];

const isIn = (host: string, domains: readonly string[]) =>
	domains.some(domain => host === domain || host.endsWith(`.${domain}`));

export const isInstagramHost = (host: string) => isIn(host, INSTAGRAM_DOMAINS);
export const isGifHost = (host: string) => isIn(host, GIF_DOMAINS);
