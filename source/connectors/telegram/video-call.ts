import {Buffer} from 'node:buffer';
import {randomInt} from 'node:crypto';
import type {tl} from '@mtcute/core';
import Long from 'long';
import type {RTCServer} from 'ntgcalls';
import type {CallContext} from '../../chat/video-call.js';
import {createMedia} from './call-media.js';
import {getPeer, type Access} from './requests.js';

function relay(connection: tl.TypePhoneConnection): RTCServer {
	const {id, ip, ipv6, port} = connection;
	const address = {id: BigInt(id.toString()), ipv4: ip, ipv6, port};
	if (connection._ === 'phoneConnectionWebrtc') {
		const {username, password, turn, stun} = connection;
		return {
			...address,
			username,
			password,
			turn: Boolean(turn),
			stun: Boolean(stun),
			tcp: false,
		};
	}

	return {
		...address,
		peerTag: Buffer.from(connection.peerTag),
		tcp: Boolean(connection.tcp),
		turn: true,
		stun: false,
	};
}

/** One outgoing call. Only this call's updates may reach its media engine. */
export class TelegramVideoCall {
	private readonly uid: bigint;
	private engine?: ReturnType<typeof createMedia>;
	private protocol?: tl.RawPhoneCallProtocol;
	private peer?: tl.RawInputPhoneCall;
	private accepted = false;
	private connectedAt = 0;
	private discarded = false;
	private readonly early: tl.TypeUpdate[] = [];
	private readonly pending: Uint8Array[] = [];
	private canSignal = false;

	private readonly access: Access;
	private readonly threadId: string;
	private readonly context: CallContext;
	constructor(access: Access, threadId: string, context: CallContext) {
		this.access = access;
		this.threadId = threadId;
		this.context = context;
		this.uid = BigInt(threadId);
	}

	public end(): void {
		this.context.end();
	}

	public async start(makeMedia = createMedia): Promise<void> {
		const {context, uid, access} = this;
		const {signal} = context;
		access.connection.assertUp();
		const user = await getPeer(access, this.threadId);
		if (user._ !== 'inputPeerUser' || BigInt(user.userId) !== uid)
			throw new Error('Invalid peer');
		signal.throwIfAborted();
		const config = await access.library.call({
			_: 'messages.getDhConfig',
			version: 0,
			randomLength: 256,
		});
		if (config._ !== 'messages.dhConfig')
			throw new Error('Missing configuration');
		signal.throwIfAborted();
		const engine = makeMedia({
			...context,
			connected: () => {
				this.connectedAt = Date.now();
				context.status('Connected');
			},
			forward: data => {
				if (!this.peer || signal.aborted) return;
				void access.library
					.call({_: 'phone.sendSignalingData', peer: this.peer, data})
					.catch(() => {
						context.end();
					});
			},
		});
		this.engine = engine;
		signal.addEventListener(
			'abort',
			() => {
				this.hangUp();
			},
			{once: true},
		);
		const {gAHash, protocol: capabilities} = await engine.init(uid, {
			g: config.g,
			p: Buffer.from(config.p),
			random: Buffer.from(config.random),
		});
		const protocol: tl.RawPhoneCallProtocol = {
			_: 'phoneCallProtocol',
			...capabilities,
			udpP2p: false,
		};
		this.protocol = protocol;
		signal.throwIfAborted();
		access.connection.assertUp();
		const {phoneCall} = await access.library.call({
			_: 'phone.requestCall',
			userId: {
				_: 'inputUser',
				userId: user.userId,
				accessHash: user.accessHash,
			},
			video: true,
			randomId: randomInt(2_147_483_647),
			protocol,
			gAHash,
		});
		if (
			phoneCall._ !== 'phoneCallWaiting' &&
			phoneCall._ !== 'phoneCallAccepted'
		) {
			context.end();
			return;
		}

		this.peer = {
			_: 'inputPhoneCall',
			id: phoneCall.id,
			accessHash: phoneCall.accessHash,
		};
		if (signal.aborted) {
			this.hangUp();
			return;
		}

		context.status('Ringing');
		this.update({_: 'updatePhoneCall', phoneCall});
		for (const update of this.early.splice(0)) this.update(update);
	}

	public update(update: tl.TypeUpdate): void {
		if (
			this.context.signal.aborted ||
			(update._ !== 'updatePhoneCall' &&
				update._ !== 'updatePhoneCallSignalingData')
		)
			return;
		if (!this.peer) {
			if (this.early.length < 64) this.early.push(update);
			return;
		}

		if (update._ === 'updatePhoneCallSignalingData') {
			if (!this.peer.id.equals(update.phoneCallId)) return;
			const data = Buffer.from(update.data);
			if (this.canSignal) this.forward(data);
			else if (this.pending.length < 64) this.pending.push(data);
			return;
		}

		const {phoneCall} = update;
		if (!this.peer.id.equals(phoneCall.id)) return;
		if (phoneCall._ === 'phoneCallDiscarded') {
			this.discarded = true;
			this.end();
		} else if (
			phoneCall._ === 'phoneCallAccepted' &&
			!this.accepted &&
			BigInt(phoneCall.participantId) === this.uid
		) {
			this.accepted = true;
			void this.connect(phoneCall, this.peer).catch(() => {
				this.end();
			});
		}
	}

	private forward(data: Uint8Array): void {
		void this.engine?.forward(data).catch(() => {
			this.end();
		});
	}

	private async connect(
		accepted: tl.RawPhoneCallAccepted,
		peer: tl.RawInputPhoneCall,
	): Promise<void> {
		const {context, engine, protocol} = this;
		if (!engine || !protocol) return;
		context.status('Connecting');
		const auth = await engine.exchange(accepted.gB);
		context.signal.throwIfAborted();
		const {phoneCall} = await this.access.library.call({
			_: 'phone.confirmCall',
			peer,
			gA: auth.gAOrB,
			keyFingerprint: Long.fromString(auth.keyFingerprint.toString()),
			protocol,
		});
		context.signal.throwIfAborted();
		if (phoneCall._ !== 'phoneCall' || !peer.id.equals(phoneCall.id))
			throw new Error('Invalid call');
		await engine.connect(
			phoneCall.connections.map(connection => relay(connection)),
			phoneCall.protocol.libraryVersions,
			phoneCall.customParameters?.data ?? '{}',
		);
		context.signal.throwIfAborted();
		this.canSignal = true;
		for (const data of this.pending.splice(0)) this.forward(data);
	}

	private hangUp(): void {
		if (!this.peer || this.discarded) return;
		this.discarded = true;
		void this.access.library
			.call({
				_: 'phone.discardCall',
				video: true,
				peer: this.peer,
				connectionId: Long.ZERO,
				duration: this.connectedAt
					? Math.floor((Date.now() - this.connectedAt) / 1000)
					: 0,
				reason: {_: 'phoneCallDiscardReasonHangup'},
			})
			.catch(() => undefined);
	}
}
