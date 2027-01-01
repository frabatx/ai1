import {z} from 'zod';

const id = z.union([
	z.string().regex(/^\d{1,64}$/),
	z.number().int().positive().transform(String),
]);
const activity = z.object({
	sender_id: id,
	activity_status: z.union([z.literal(1), z.literal(0)]),
});
const direct = z.object({
	path: z
		.string()
		.regex(/^\/direct_v2\/threads\/\d{1,64}\/activity_indicator_id(?:\/|$)/),
	value: activity,
});
const subscription = activity.extend({thread_id: id});

/** The realtime mixin unwraps direct events and GraphQL subscriptions separately. */
export function parseTyping(event: unknown, self: string) {
	const record = direct.safeParse(event).data;
	const data = record
		? {...record.value, thread_id: record.path.split('/')[3]!}
		: subscription.safeParse(event).data;
	if (!data || data.sender_id === self) return undefined;
	return {
		threadId: data.thread_id,
		userId: data.sender_id,
		isTyping: data.activity_status === 1,
	};
}
