// Enough to recognize what comes twice, even in an app that stays open all day
const MAX_REMEMBERED = 5000;

/** Adds to a memory that forgets the oldest things, not to grow forever. */
export function remember<T>(
	memory: Map<string, T>,
	id: string,
	value: T,
	max = MAX_REMEMBERED,
): void {
	memory.delete(id);
	memory.set(id, value);
	if (memory.size > max) memory.delete([...memory.keys()][0]!);
}
