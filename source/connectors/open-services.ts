import {Hub, type ClosedService, type Member} from '../chat/hub.js';
import {getErrorText} from '../utils/error-text.js';
import type {Service} from './services.js';

/** Opens every service at the same time: one that cannot be opened is told. */
export async function openServices(services: readonly Service[]): Promise<Hub> {
	const members: Member[] = [];
	const closed: ClosedService[] = [];
	const answers = await Promise.allSettled(
		services.map(async ({open}) => open()),
	);
	for (const [index, answer] of answers.entries()) {
		const {info} = services[index]!;
		if (answer.status === 'fulfilled') {
			members.push({info, connector: answer.value});
		} else {
			closed.push({service: info, problem: getErrorText(answer.reason)});
		}
	}

	if (members.length > 0) return new Hub(members, closed);
	throw new Error(
		closed.length === 1
			? closed[0]!.problem
			: closed
					.map(({service, problem}) => `${service.name}: ${problem}`)
					.join('\n'),
	);
}
