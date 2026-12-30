import zod from 'zod';

/** How WhatsApp calls a message, for when it has to be named again */
const anchor = zod.object({
	id: zod.string(),
	fromMe: zod.boolean(),
	participant: zod.string().optional(),
	/** In milliseconds */
	time: zod.number(),
});
export type Anchor = zod.infer<typeof anchor>;

const lastMessage = anchor.extend({
	/** When it disappears on its own */
	expiresAt: zod.number().optional(),
	/** Deleted, or taken back: it is only to know until when the chat goes */
	isGone: zod.boolean().optional(),
});

export type LastMessage = zod.infer<typeof lastMessage>;

/** Something others sent that is still to read, and is not in memory */
const missedMessage = anchor.omit({fromMe: true}).extend({
	/** How WhatsApp called the chat, if not as its last message */
	remoteJid: zod.string().optional(),
	expiresAt: zod.number().optional(),
});
export type Missed = zod.infer<typeof missedMessage> & {
	/** Its place among the others, as in `StoredMessage` */
	readonly order: number;
};

/**
 * What is kept of a chat when the app closes: which one, and until when. No
 * names and no texts: those come again from WhatsApp and from the phone.
 */
export const savedChats = zod.array(
	zod.object({
		id: zod.string(),
		/** The screen can still call it as before two chats became one */
		formerIds: zod.array(zod.string()).optional(),
		/** How to reach who it is with, or none if nobody knows it anymore */
		jids: zod.array(zod.string()),
		/** A number that was theirs, and is of someone else */
		formerPhone: zod.string().optional(),
		address: zod.string(),
		/** Missing if it was only opened: nothing was ever written there */
		last: lastMessage.optional(),
		/** Which ones are to read, from the oldest */
		missed: zod.array(missedMessage).optional(),
		/** How many more there are before them, and after when */
		unread: zod.tuple([zod.number(), zod.number()]).optional(),
		isMarkedUnread: zod.boolean().optional(),
		/** For how many seconds messages stay, and since when */
		timer: zod.tuple([zod.number(), zod.number()]).optional(),
	}),
);
export type SavedChat = zod.infer<typeof savedChats>[number];
