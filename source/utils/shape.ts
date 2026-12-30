// What Instagram sends changes without notice. These say what something looks
// like, for the logs, leaving out who and what it is about: only words known to
// be Instagram's are written, since names and ids can be anywhere

const FIELD_WORDS = new Set(
	`action activity actor ad address animated api at attachment audio bubble by
	can candidates caption client clip collapsible context count create created cta
	dash data delta direct display duration emoji event expire expires expiring
	fallback favicon generic has header height hide icon id ids image images info
	is item items key kind layout like liked likes link list log manifest mark
	marked max media mention message messages mime mode mutation name num op
	original pagination participants path permanent pk placeholder playable playback
	preview raven reaction reactions read receipt reel replay replayed reply secs
	seen sender seq share should size snippet source state status story subtitle
	summary tag target text thread threads time timestamp title token tq type
	unread unseen uq uri url us user users v1 v2 value version versions video view
	viewer visual width xma`.split(/\s+/),
);

/** `item_alice_1002` becomes `item_…_#` */
const describeName = (name: string): string =>
	name
		.split('_')
		.map(word =>
			FIELD_WORDS.has(word) ? word : /^\d+$/.test(word) ? '#' : '…',
		)
		.join('_');

/** `emoji, …, …` becomes `emoji, …×2` */
function join(descriptions: string[], separator: string): string {
	const counts = new Map<string, number>();
	for (const description of descriptions) {
		counts.set(description, (counts.get(description) ?? 0) + 1);
	}

	return [...counts]
		.map(([description, count]) =>
			count > 1 ? `${description}×${count}` : description,
		)
		.join(separator);
}

/** `path=/direct_v2/threads/#/items/#, emoji:string` */
export function describeShape(value: unknown): string {
	if (typeof value !== 'object' || value === null) return typeof value;

	return join(
		Object.entries(value).map(([name, content]) =>
			name === 'path' && typeof content === 'string'
				? `path=${describePath(content)}`
				: `${describeName(name)}:${typeof content}`,
		),
		', ',
	);
}

// The other parts of a path can be anyone's
const PATH_PARTS = new Set([
	'',
	'direct_v2',
	'has_seen',
	'inbox',
	'items',
	'likes',
	'participants',
	'reactions',
	'threads',
	'visual_items',
	'visual_threads',
]);

const describePath = (path: string) =>
	path
		.split('/')
		.map(part => (PATH_PARTS.has(part) ? part : /^\d+$/.test(part) ? '#' : '…'))
		.join('/');

/** `IgResponseError 400`, without the message: it can say who and what. */
export function describeError(error: unknown): string {
	if (!(error instanceof Error)) return typeof error;

	const {code, status, response} = error as {
		code?: unknown;
		status?: unknown;
		response?: {statusCode?: unknown};
	};
	return [error.name, code, status ?? response?.statusCode]
		.filter(
			part =>
				typeof part === 'number' ||
				(typeof part === 'string' && /^\w{1,40}$/.test(part)),
		)
		.join(' ');
}

const HOSTS = new Set([
	'www.instagram.com',
	'instagram.com',
	'l.instagram.com',
	'ig.me',
]);
const PROTOCOLS = new Set(['http:', 'https:', 'instagram:']);
const ADDRESS_WORDS = new Set([
	'_n',
	'_u',
	'direct',
	'highlights',
	'p',
	'reel',
	'reels',
	's',
	'share',
	'stories',
	'story',
	'tv',
]);
const PARAMETERS = new Set([
	'e',
	'id',
	'igsh',
	'igshid',
	'media_id',
	'reel_id',
	'reel_owner_id',
	'story_media_id',
	'u',
	'utm_medium',
	'utm_source',
]);

/** `https://www.instagram.com/stories/…/#?utm_source` */
export function describeAddress(address: string | undefined): string {
	if (!address) return 'no address';
	if (!URL.canParse(address)) return 'not an address';

	const {protocol, host, pathname, searchParams} = new URL(address);
	const parts = pathname.split('/').filter(Boolean);
	const words = parts.map((part, index) => {
		if (/^\d+$/.test(part)) return '#';
		// What follows is the name of who posted them, whatever it is
		const isName = parts[index - 1] === 'stories' && part !== 'highlights';
		return ADDRESS_WORDS.has(part) && !isName ? part : '…';
	});
	const names = [...searchParams.keys()].map(name =>
		PARAMETERS.has(name) ? name : '…',
	);
	return [
		PROTOCOLS.has(protocol) ? protocol : '…:',
		'//',
		[HOSTS.has(host) ? host : '…', ...words].join('/'),
		names.length > 0 ? `?${join(names, '&')}` : '',
	].join('');
}
