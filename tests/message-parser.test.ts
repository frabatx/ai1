/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import test from 'ava';
import {MessageSyncMessageTypes} from 'instagram_mqtt';
import {
	parseMessageItem,
	getSeenByOthersAt,
} from '../source/connectors/instagram/message-parser.js';
import type {TextMessage} from '../source/chat/types.js';

const mockContext = {
	userCache: new Map<string, string>(),
	currentUserId: '1001',
};

test('parseMessageItem parses standard text message', t => {
	const rawMessage = {
		item_id: 'msg_123',
		user_id: 1002,
		timestamp: String(Date.now() * 1000), // Microseconds usually
		item_type: MessageSyncMessageTypes.Text,
		text: 'Hello world',
	};

	// We have to cast here to match the RealChatItem internal type
	const result = parseMessageItem(rawMessage as any, 'thread_1', mockContext);

	t.truthy(result);
	t.is(result?.id, 'msg_123');
	t.is(result?.itemType, 'text');
	t.is((result as TextMessage)?.text, 'Hello world');
	t.false(result?.isOutgoing);
});

test('parseMessageItem handles outgoing messages properly', t => {
	const rawMessage = {
		item_id: 'msg_124',
		user_id: 1001, // matches currentUserId
		timestamp: String(Date.now() * 1000),
		item_type: MessageSyncMessageTypes.Text,
		text: 'My outgoing message',
	};

	const result = parseMessageItem(rawMessage as any, 'thread_1', mockContext);

	t.truthy(result);
	t.true(result?.isOutgoing);
});

test('parseMessageItem skips items without item_id', t => {
	const rawMessage = {
		user_id: 1002,
		item_type: MessageSyncMessageTypes.Text,
		text: 'Invalid message',
	};

	const result = parseMessageItem(rawMessage as any, 'thread_1', mockContext);

	t.is(result, undefined);
});

test('getSeenByOthersAt ignores who is reading and malformed times', t => {
	t.deepEqual(
		getSeenByOthersAt(
			{
				1001: {timestamp: '1767171900000000'},
				1002: {timestamp: '1767171600000000'},
				1003: {timestamp: '1767171700000000'},
				1004: {},
			},
			'1001',
		),
		new Date(1_767_171_700_000),
	);
	t.is(getSeenByOthersAt({1001: {timestamp: '1'}}, '1001'), undefined);
	t.is(getSeenByOthersAt(undefined, '1001'), undefined);
	t.is(getSeenByOthersAt({1002: null}, '1001'), undefined);
});
