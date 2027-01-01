/* eslint-disable @typescript-eslint/no-unsafe-call */

import test from 'ava';
import {
	getMediaIdFromUrl,
	parseInstagramRedirectUrl,
	parseRichContent,
} from '../source/connectors/instagram/rich-media-parser.js';

const me = '1001';
const image = {
	candidates: [{url: 'https://cdn.example/a.jpg', width: 10, height: 20}],
};
const video = [{url: 'https://cdn.example/a.mp4', width: 10, height: 20}];

test('getMediaIdFromUrl reads every kind of address', t => {
	// Known pair: the code is the id written in base 64
	t.is(
		getMediaIdFromUrl('https://www.instagram.com/p/BAAAAAAAAAB/'),
		'1152921504606846977',
	);
	t.is(
		getMediaIdFromUrl(
			'https://www.instagram.com/reel/BAAAAAAAAABprivateToken/',
		),
		'1152921504606846977',
	);
	t.is(getMediaIdFromUrl('https://www.instagram.com/reel/AAA/?id=42_7'), '42');
	t.is(getMediaIdFromUrl('https://www.instagram.com/stories/bob/99/'), '99');
	t.is(
		getMediaIdFromUrl('https://www.instagram.com/s/aGk?story_media_id=8_9'),
		'8',
	);
	t.is(
		getMediaIdFromUrl('https://www.instagram.com/stories/highlights/17/'),
		undefined,
	);
	t.is(
		getMediaIdFromUrl(
			'https://www.instagram.com/stories/highlights/17/?story_media_id=8_9',
		),
		'8',
	);
	// The story comes first, whatever follows
	t.is(
		getMediaIdFromUrl('https://www.instagram.com/stories/bob/99/?id=7'),
		'99',
	);
	t.is(
		getMediaIdFromUrl('https://www.instagram.com/stories/bob/?media_id=7_1'),
		'7',
	);
	t.is(getMediaIdFromUrl('https://www.instagram.com/bob/reel/AAB/'), '1');
	// Numbers that are something else
	for (const address of [
		'bob/?id=42',
		'?id=42',
		'reels/audio/42/',
		'reels/audio',
		'p/BA%21/',
		'reel/Abc.de/',
		'stories/bob/?media_id=42abc',
		'explore/locations/42/',
		's/aGk?id=42',
	]) {
		t.is(getMediaIdFromUrl(`https://www.instagram.com/${address}`), undefined);
	}

	t.is(getMediaIdFromUrl('https://shop.example/item?id=42'), undefined);
	t.is(getMediaIdFromUrl('https://www.instagram.com/bob/'), undefined);
	t.is(getMediaIdFromUrl('not an address'), undefined);
	t.is(getMediaIdFromUrl(undefined), undefined);
});

test('reels are parsed from both the full and the preview-only format', t => {
	const full = parseRichContent(
		{
			item_type: 'clip',
			clip: {
				clip: {
					id: '5',
					user: {pk: 1, username: 'bob'},
					image_versions2: image,
					video_versions: video,
					media_type: 2,
				},
			},
		},
		me,
	);
	t.like(full, {itemType: 'share', shareKind: 'reel'});
	t.true(full?.itemType === 'share' && full.fetchId === undefined);

	const preview = parseRichContent(
		{
			item_type: 'xma_clip',
			xma_clip: [
				{
					target_url: 'https://www.instagram.com/reel/AAA/?id=42_7',
					preview_url: 'https://cdn.example/p.jpg',
					header_title_text: 'bob',
				},
			],
		},
		me,
	);
	t.like(preview, {
		itemType: 'share',
		shareKind: 'reel',
		fetchId: '42',
	});
});

test('links with a preview keep the text and lead to the real address', t => {
	const parse = (text?: string) =>
		parseRichContent(
			{
				item_type: 'xma_link',
				text,
				xma_link: [
					{
						title_text: 'A concert',
						target_url:
							'https://l.instagram.com/?u=https%3A%2F%2Fvideo.example%2Fabc&e=token',
					},
				],
			},
			me,
		);
	const url = 'https://video.example/abc';
	t.deepEqual(parse('look: https://video.example/abc'), {
		itemType: 'link',
		link: {text: 'look: https://video.example/abc', url},
	});
	t.deepEqual(parse(), {itemType: 'link', link: {text: 'A concert', url}});
	t.is(parseRichContent({item_type: 'xma_link'}, me), undefined);
});

test('view-once media cannot be reopened, replayable media can', t => {
	const parse = (view_mode: string, seen: number[]) =>
		parseRichContent(
			{
				item_type: 'raven_media',
				visual_media: {
					view_mode,
					seen_user_ids: seen,
					media: {id: '1', media_type: 1, image_versions2: image},
				},
			},
			me,
		);

	const fresh = parse('once', []);
	t.like(fresh, {itemType: 'view_once', openCount: 0, isOver: false});
	t.true(fresh?.itemType === 'view_once' && fresh.media !== undefined);

	const opened = parse('once', [1001]);
	t.like(opened, {itemType: 'view_once', openCount: 1, isOver: true});
	t.true(opened?.itemType === 'view_once' && opened.media === undefined);

	// Without its address it is not over: Instagram can be asked for it
	const missing = parseRichContent(
		{
			item_type: 'raven_media',
			visual_media: {view_mode: 'once', media: {media_type: 2}},
		},
		me,
	);
	t.like(missing, {mediaKind: 'video', media: undefined, isOver: false});

	const replayable = parse('replayable', [1001]);
	t.true(
		replayable?.itemType === 'view_once' && replayable.media !== undefined,
	);

	// "Keep in chat" photos behave like any other photo
	t.like(parse('permanent', []), {itemType: 'media'});
});

test('voice messages, GIFs and expired stories', t => {
	t.deepEqual(
		parseRichContent(
			{
				item_type: 'voice_media',
				voice_media: {
					media: {
						audio: {
							audio_src: 'https://cdn.example/v.m4a',
							duration: 900,
							waveform_data: [0.1, 1, 0],
						},
					},
				},
			},
			me,
		),
		{
			itemType: 'voice',
			file: {ref: 'https://cdn.example/v.m4a'},
			durationMs: 900,
			waveform: [0.1, 1, 0],
		},
	);
	// Without its shape, or with something else there, it can still be heard
	const audio = {audio_src: 'https://cdn.example/v.m4a', duration: Number.NaN};
	for (const waveform of [undefined, 'loud', ['a'], [null]]) {
		t.like(
			parseRichContent(
				{
					item_type: 'voice_media',
					voice_media: {media: {audio: {...audio, waveform_data: waveform}}},
				},
				me,
			),
			{itemType: 'voice', durationMs: undefined, waveform: undefined},
		);
	}

	t.like(
		parseRichContent(
			{
				item_type: 'animated_media',
				animated_media: {
					images: {fixed_height: {url: 'https://g.example/a.gif', width: '20'}},
				},
			},
			me,
		),
		{itemType: 'media'},
	);
	t.like(parseRichContent({item_type: 'story_share', story_share: {}}, me), {
		itemType: 'placeholder',
	});
	t.is(parseRichContent({item_type: 'something_new'}, me), undefined);
});

test('an Instagram sticker prefers a still and can also arrive as WebP alone', t => {
	const parse = (images: Record<string, unknown>, flag = '1') =>
		parseRichContent(
			{
				item_type: 'animated_media',
				animated_media: {id: '7', is_sticker: flag, images},
			},
			me,
		);
	const still = {
		url: 'https://cdn.example/still.gif',
		width: '100',
		height: '80',
	};
	const full = {
		webp: 'https://cdn.example/b.webp',
		mp4: 'https://cdn.example/b.mp4',
	};
	t.like(parse({fixed_height_still: still, fixed_height: full}), {
		itemType: 'media',
		media: {
			kind: 'video',
			isSticker: true,
			photos: [{ref: still.url, width: 100, height: 80}, {ref: full.webp}],
			videos: [{ref: full.mp4}],
		},
	});
	t.like(parse({fixed_width: {webp: full.webp}}), {
		media: {kind: 'photo', isSticker: true, photos: [{ref: full.webp}]},
	});
	t.deepEqual(parse({}), {itemType: 'placeholder', text: 'Sticker'});
	const gif = parse({fixed_height: still}, '0');
	t.true(gif?.itemType === 'media' && !gif.media.isSticker);
});

test('an answer to a story comes with the story, as long as it is there', t => {
	const media = {
		id: '7_1',
		user: {username: 'bob'},
		image_versions2: {candidates: [{url: 'https://cdn.example/s.jpg'}]},
	};
	const parse = (story: Record<string, unknown>) =>
		parseRichContent({item_type: 'reel_share', reel_share: story}, me);

	const answer = parse({type: 'reply', text: 'lovely', media});
	t.like(answer, {itemType: 'share', shareKind: 'story', text: 'lovely'});
	t.true(answer?.itemType === 'share' && answer.post.author === 'bob');
	t.like(parse({type: 'mention', text: '', media}), {
		itemType: 'share',
		text: '[Mentioned in a story]',
	});
	t.like(parse({type: 'reaction', text: '😍', media}), {
		text: '[Reacted to a story] 😍',
	});

	// Once it is over only who posted it is left
	for (const rest of [undefined, {id: '7_1', user: {username: 'bob'}}]) {
		t.deepEqual(parse({type: 'reply', text: 'lovely', media: rest}), {
			itemType: 'placeholder',
			text: '[Replied to a story] lovely',
		});
	}

	t.like(
		parseRichContent(
			{item_type: 'story_share', story_share: {message: 'look', media}},
			me,
		),
		{itemType: 'share', shareKind: 'story', text: 'look'},
	);
});

test('a shared story is never an unknown type', t => {
	const parse = (...shares: Array<Record<string, string>>) =>
		parseRichContent(
			{item_type: 'xma_story_share', xma_story_share: shares},
			me,
		);

	t.like(
		parse({
			target_url: 'https://www.instagram.com/stories/bob/99?utm_source=x',
			header_title_text: 'bob',
		}),
		{itemType: 'share', shareKind: 'story', fetchId: '99'},
	);

	// Without a number there is still the picture that came with it
	const picture = parse({
		target_url: 'https://www.instagram.com/bob/',
		preview_url: 'https://cdn.example/p.jpg',
		header_title_text: 'bob',
	});
	t.like(picture, {itemType: 'share', shareKind: 'story'});
	t.true(picture?.itemType === 'share' && picture.fetchId === undefined);

	t.deepEqual(parse({title_text: 'No longer available'}), {
		itemType: 'placeholder',
		text: '[Story not available] No longer available',
	});
	t.deepEqual(parse(), {
		itemType: 'placeholder',
		text: '[Story not available]',
	});
});

test('a card that is not a post leads where it says', t => {
	const parse = (target_url?: string) =>
		parseRichContent(
			{
				item_type: 'generic_xma',
				generic_xma: [{title_text: 'A shop', target_url}],
			},
			me,
		);
	t.deepEqual(parse('https://shop.example/item?id=42'), {
		itemType: 'link',
		link: {text: 'A shop', url: 'https://shop.example/item?id=42'},
	});
	t.like(parse('https://www.instagram.com/reel/AAA/?id=42_7'), {
		itemType: 'share',
		shareKind: 'reel',
	});
	t.is(parse(), undefined);
});

test('an address behind a redirect is taken as it is', t => {
	const address = 'https://shop.example/search?q=100%25%20wool&next=a%2Fb';
	const redirect = new URL('https://l.instagram.com/?e=1');
	redirect.searchParams.set('u', address);
	t.is(parseInstagramRedirectUrl(redirect.href), address);
	t.is(parseInstagramRedirectUrl(address), address);
});

test('a preview without a size gets a usual one', t => {
	const parse = (type: 'xma_story_share' | 'xma_media_share') => {
		const share = {
			target_url: 'https://www.instagram.com/bob/',
			preview_url: 'https://scontent.cdninstagram.com/a.jpg',
		};
		const content = parseRichContent({item_type: type, [type]: [share]}, '1');
		return content?.itemType === 'share'
			? content.post.items[0]?.photos[0]
			: undefined;
	};

	t.like(parse('xma_story_share'), {width: 1080, height: 1920});
	t.like(parse('xma_media_share'), {width: 1080, height: 1350});
});
