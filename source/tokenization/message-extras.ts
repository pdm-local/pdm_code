import {IMAGE_TOKEN_ESTIMATE} from '@/constants';
import type {Message} from '@/types/core';

/**
 * Tokens a message costs beyond its text: the arguments of its tool calls
 * (a `write_file` call carries the whole file) and its images. Vision models
 * size an image differently, so each one counts as a fixed estimate.
 */
export function countMessageExtras(
	message: Message,
	encode: (text: string) => number,
): number {
	let total = (message.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE;
	for (const call of message.tool_calls ?? []) {
		const args = call.function.arguments as unknown;
		total += encode(
			call.function.name +
				(typeof args === 'string' ? args : JSON.stringify(args ?? {})),
		);
	}
	return total;
}
