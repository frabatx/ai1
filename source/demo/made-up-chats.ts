import type {Post, ShareMessage} from '../chat/types.js';
import {makeWaveform} from './made-up-media.js';

export const ME = 'me';
const DAY = 24 * 60;

type Content = Record<string, unknown>;

export type MadeUpChat = {
	readonly name: string;
	/** Only of a group */
	readonly members?: readonly string[];
	readonly isUnread?: boolean;
	readonly isMuted?: boolean;
	readonly isRequest?: boolean;
	/** When the other person read it last */
	readonly seenMinutesAgo?: number;
	readonly lines: ReadonlyArray<
		readonly [who: string, minutesAgo: number, what: Content]
	>;
};

const text = (text: string): Content => ({itemType: 'text', text});

const link = (url: string, text: string): Content => ({
	itemType: 'link',
	link: {url, text},
});

const file = (name: string, size: number): Content => ({
	itemType: 'file',
	file: {ref: 'landscape'},
	name,
	size,
});

const voice = (seconds: number): Content => ({
	itemType: 'voice',
	file: {ref: `voice-${seconds}`},
	durationMs: seconds * 1000,
	waveform: makeWaveform(seconds * 10),
});

type Shape = 'landscape' | 'portrait';

const makeMedia = (shape: Shape, count = 1) => {
	const [width, height] = shape === 'portrait' ? [800, 1200] : [1200, 800];
	return Array.from({length: count}, () => ({
		id: shape,
		kind: 'photo',
		photos: [{ref: shape, width, height}],
		videos: [],
	}));
};

const photo = (shape: Shape): Content => ({
	itemType: 'media',
	media: makeMedia(shape)[0],
});

const viewOnce = (shape: Shape): Content => ({
	...photo(shape),
	itemType: 'view_once',
	viewMode: 'once',
	mediaKind: 'photo',
	openCount: 0,
});

const share = (
	shareKind: ShareMessage['shareKind'],
	shape: Shape,
	post: Pick<Post, 'author' | 'caption'>,
): Content => ({
	itemType: 'share',
	shareKind,
	post: {
		id: shape,
		likeCount: 12,
		commentCount: 3,
		items: makeMedia(shape),
		...post,
	},
});

export const instagramChats: readonly MadeUpChat[] = [
	{
		name: 'Ada',
		isUnread: true,
		seenMinutesAgo: 26,
		lines: [
			['Ada', 34, text('Look at this view')],
			['Ada', 33, photo('landscape')],
			[
				ME,
				27,
				{
					...text('Wonderful! Where is it?'),
					reactions: [{emoji: '😍', senderId: 'Ada'}],
				},
			],
			['Ada', 9, text('Two hours from home, above the lake')],
			['Ada', 8, voice(8)],
			['Ada', 7, voice(5)],
		],
	},
	{
		name: 'Grace',
		lines: [
			['Grace', 55, text('Dinner at eight?')],
			[ME, 52, text("Perfect, I'll bring dessert")],
			[
				'Grace',
				50,
				share('reel', 'portrait', {
					author: 'the.pastry.corner',
					caption: 'Tiramisu in five minutes, with no eggs and no excuses',
				}),
			],
		],
	},
	{
		name: 'Margaret',
		lines: [
			['Margaret', 2 * DAY, text('We got the tickets! 🎉')],
			[
				'Margaret',
				2 * DAY - 1,
				share('post', 'landscape', {
					author: 'open.air.concerts',
					caption: 'One night only, at the foot of the mountains',
				}),
			],
		],
	},
	{
		name: 'Katherine',
		lines: [
			[ME, 9 * DAY, text('Happy birthday! 🎂')],
			['Katherine', 9 * DAY - 5, text('Thank you!')],
			[
				'Katherine',
				8 * DAY,
				{
					...share('story', 'portrait', {author: ME, caption: undefined}),
					text: 'Wow, take me with you!',
				},
			],
		],
	},
	{
		name: 'Someone new',
		isUnread: true,
		isRequest: true,
		lines: [['Someone new', 90, text('Can I write to you?')]],
	},
];

export const telegramChats: readonly MadeUpChat[] = [
	{
		name: 'Book club',
		members: ['Grace', 'Alan'],
		isUnread: true,
		lines: [
			[
				'Grace',
				41,
				link('https://example.com', 'The next one: https://example.com'),
			],
			['Alan', 12, text('I like it 📚')],
		],
	},
	{
		name: 'Alan',
		isUnread: true,
		lines: [['Alan', 15, viewOnce('portrait')]],
	},
	{
		name: 'Joan',
		seenMinutesAgo: DAY,
		lines: [
			['Joan', DAY + 95, file('Garden plan.pdf', 2_400_000)],
			[ME, DAY + 70, text('The roses on the left, then?')],
			['Joan', DAY + 60, text('Of course, where there is sun')],
		],
	},
];

export const whatsappChats: readonly MadeUpChat[] = [
	{
		name: 'Climbing',
		members: ['Barbara', 'Edsger'],
		isUnread: true,
		lines: [
			[
				'Barbara',
				DAY + 1,
				{
					itemType: 'media',
					media: {
						id: 'sticker',
						kind: 'photo',
						isSticker: true,
						photos: [{ref: 'sticker', width: 256, height: 256}],
						videos: [],
					},
				},
			],
			['Barbara', DAY, text('Saturday, if it is sunny')],
			['Edsger', DAY - 2, text('I have the rope')],
		],
	},
	{
		name: 'Neighbours',
		members: ['Dennis', 'Radia'],
		isMuted: true,
		lines: [['Radia', 3 * DAY, text('The lift works again')]],
	},
	{
		name: 'Hedy',
		lines: [
			['Hedy', 4 * DAY, voice(12)],
			[ME, 4 * DAY - 30, text('What a story 😂')],
		],
	},
];
