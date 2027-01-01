import zod from 'zod';

const relay = zod.int().positive().max(64);
const bytes = (limit: number) =>
	zod
		.instanceof(Uint8Array)
		.refine(data => data.byteLength > 0 && data.byteLength <= limit);
const credential = zod
	.string()
	.min(1)
	.max(1024)
	.regex(/^[!-~]+$/);
export const relayEndpoint = zod.object({
	ip: zod.ipv4(),
	port: zod.union([zod.literal(3478), zod.literal(3480)]),
	iceUfrag: credential,
	icePwd: credential,
});

export const callEvent = zod.discriminatedUnion('kind', [
	zod.object({kind: zod.enum(['ringing', 'connected', 'ended'])}),
	zod.object({kind: zod.literal('audio'), data: bytes(64 * 1024)}),
	zod.object({
		kind: zod.literal('video'),
		data: bytes(2 * 1024 * 1024),
		rotation: zod.union([
			zod.literal(0),
			zod.literal(90),
			zod.literal(180),
			zod.literal(270),
		]),
	}),
	zod.object({kind: zod.literal('dial'), relay, endpoint: relayEndpoint}),
	zod.object({kind: zod.literal('packet'), relay, data: bytes(64 * 1024)}),
	zod.object({kind: zod.literal('close'), relay}),
]);
export type CallEvent = zod.infer<typeof callEvent>;
export type CallTarget = string | {offerId: number; video: boolean};
export type CallInput =
	| {kind: 'answer'; offerId: number; video: boolean}
	| {kind: 'start'; threadId: string}
	| {kind: 'stop'}
	| {kind: 'mute'; muted: boolean}
	| {kind: 'audio' | 'video'; data: Uint8Array}
	| {kind: 'open' | 'close'; relay: number}
	| {kind: 'packet'; relay: number; data: Uint8Array};
