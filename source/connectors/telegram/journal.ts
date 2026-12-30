/** Longer than anything that is asked can take, with all its turns */
const KEPT_MS = 10 * 60_000;

/** How something was changed; nothing is left when it was taken back */
type Change<Item> = (item: Item) => Item | undefined;

/**
 * What happened lately. An answer can be written before something happens and
 * come after it: it is done again on what the answer brings, or it would undo it.
 */
export class Journal<Item> {
	private readonly notes: Array<{
		readonly id: string;
		readonly at: number;
		readonly change: Change<Item>;
	}> = [];

	private readonly now: () => number;

	/** @param now - In milliseconds, the same that say when something is asked */
	constructor(now: () => number = () => performance.now()) {
		this.now = now;
	}

	public note(id: string, change: Change<Item>): void {
		const at = this.now();
		const kept = this.notes.findIndex(note => at - note.at < KEPT_MS);
		this.notes.splice(0, kept === -1 ? this.notes.length : kept);
		this.notes.push({id, at, change});
	}

	/** Something as it came in an answer, with what happened since it was asked */
	public replay(id: string, askedAt: number, item: Item): Item | undefined {
		let current: Item | undefined = item;
		for (const note of this.notes) {
			if (note.id !== id || note.at < askedAt) continue;
			current = note.change(current);
			if (current === undefined) return undefined;
		}

		return current;
	}
}
