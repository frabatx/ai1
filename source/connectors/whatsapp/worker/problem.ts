import type {ProblemCode} from '../protocol.js';

/** Something that did not work, as the app has to be told. */
export class Problem extends Error {
	override name = 'Problem';
	readonly code: ProblemCode;

	constructor(code: ProblemCode, options?: ErrorOptions) {
		super(code, options);
		this.code = code;
	}
}

/** @throws Problem if it is not over in time: what comes later is ignored */
export async function inTime<Value>(
	work: Promise<Value>,
	ms: number,
	code: ProblemCode,
): Promise<Value> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => {
					reject(new Problem(code));
				}, ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** The number in an error of the library, such as 408 or 463. */
export function getStatusCode(error: unknown): number | undefined {
	const {output, status} = (error ?? {}) as {
		output?: {statusCode?: unknown};
		status?: unknown;
	};
	const code = output?.statusCode ?? status;
	return typeof code === 'number' ? code : undefined;
}
