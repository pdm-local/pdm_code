import {getAllSubagentProgress} from '@/services/subagent-events';

const POLL_MS = 1000;
const QUIET_MS = 60_000;

/**
 * Return a function that prints what the subagents did since its last call.
 *
 * @param print - Receives one line per tool used, and one a minute otherwise
 * @param startedAt - Time in ms the reporting starts from
 */
export function createSubagentReporter(
	print: (line: string) => void,
	startedAt: number,
): (now: number) => void {
	const earlier = new Set(getAllSubagentProgress().keys());
	const seen = new Map<string, {tools: number; printedAt: number}>();

	return now => {
		for (const [id, progress] of getAllSubagentProgress()) {
			if (earlier.has(id)) continue;
			const last = seen.get(id) ?? {tools: 0, printedAt: startedAt};
			seen.set(id, last);

			for (const tool of progress.toolHistory.slice(last.tools)) {
				print(`  ${progress.subagentName}: ${tool}`);
				last.printedAt = now;
			}
			last.tools = progress.toolHistory.length;

			if (now - last.printedAt >= QUIET_MS) {
				last.printedAt = now;
				const minutes = Math.round((now - startedAt) / 60_000);
				print(
					`  ${progress.subagentName}: still working after ${minutes} min, ` +
						`${progress.toolCallCount} tool calls, ${progress.tokenCount} tokens`,
				);
			}
		}
	};
}

/** Report on subagents while `work` runs. */
export async function withSubagentStatus<T>(
	print: (line: string) => void,
	work: () => Promise<T>,
): Promise<T> {
	const report = createSubagentReporter(print, Date.now());
	const timer = setInterval(() => report(Date.now()), POLL_MS);
	try {
		return await work();
	} finally {
		clearInterval(timer);
		report(Date.now());
	}
}
