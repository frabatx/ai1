const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const months = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];

const pad = (value: number) => String(value).padStart(2, '0');

const toDayStart = (date: Date) =>
	new Date(date.getFullYear(), date.getMonth(), date.getDate());

export function isSameDay(a: Date, b: Date): boolean {
	return a.toDateString() === b.toDateString();
}

/** `09:05` */
export function formatTime(date: Date): string {
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * The day of a message: `Today`, `Yesterday`, then `Mon 22 December`. The
 * short form fits a column: `Mon` in the last week, then `22/12`.
 */
export function formatDay(
	date: Date,
	length: 'long' | 'short' = 'long',
	now = new Date(),
): string {
	const days = Math.round(
		(toDayStart(now).getTime() - toDayStart(date).getTime()) / 86_400_000,
	);
	const weekday = weekdays[date.getDay()]!;
	const isThisYear = date.getFullYear() === now.getFullYear();

	if (length === 'short') {
		if (days > 0 && days < 7) return weekday;
		const day = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
		return isThisYear ? day : `${day}/${pad(date.getFullYear() % 100)}`;
	}

	if (days === 0) return 'Today';
	if (days === 1) return 'Yesterday';
	const day = `${weekday} ${date.getDate()} ${months[date.getMonth()]!}`;
	return isThisYear ? day : `${day} ${date.getFullYear()}`;
}

/** `1:05` */
export function formatDuration(milliseconds: number): string {
	const seconds = Math.round(milliseconds / 1000);
	return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
}
