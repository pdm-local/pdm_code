import type {ToolCall, ToolResult} from '@/types/core';
import {redactValue} from '@/utils/logging/redaction';
import {parseToolArguments} from '@/utils/tool-args-parser';

const MAX_LINE = 160;

// The one argument that says what a call does. Anything else, such as the text
// for a file, stays out of the log.
const SHOWN_ARGUMENTS = [
	'command',
	'path',
	'pattern',
	'query',
	'url',
	'operation',
	'subagent_type',
];

const SECRET_VALUES = [
	// TOKEN=value, "api-key: value", --password value
	/((?:password|passwd|token|secret|api[_-]?key)["']?\s*[=:]\s*["']?|--(?:password|token|secret|api-key)\s+)(?!\[)[^\s"']+/gi,
	/(authorization:\s*(?:bearer|basic)?\s*)[^\s"']+/gi,
	// http://user:value@host
	/(\/\/[^\s/:@]+:)[^\s/@]+(?=@)/g,
];

/** Put text on one line, without secrets, at most MAX_LINE characters. */
function toLine(text: string): string {
	const safe = SECRET_VALUES.reduce(
		(line, pattern) => line.replace(pattern, '$1[REDACTED]'),
		text.replace(/\s+/g, ' ').trim(),
	);
	const line = String(redactValue(safe));
	return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

export function describeCall(toolCall: ToolCall): string {
	const {name, arguments: rawArguments} = toolCall.function;
	// Arguments that cannot be read come back as text, which has no such keys.
	const args = parseToolArguments<Record<string, unknown>>(rawArguments ?? {});
	const shown = SHOWN_ARGUMENTS.map(key => args[key]).find(
		value => typeof value === 'string',
	);
	return toLine(shown ? `${name} ${String(shown)}` : name);
}

/**
 * Say how a tool call ended.
 *
 * @param ms - How long the call took
 */
export function describeResult(
	result: ToolResult,
	ms: number,
): {failed: boolean; line: string} {
	const content = String(result.content ?? '');
	const exitCode = /^EXIT_CODE: (\d+)$/m.exec(content.split('\n', 1)[0] ?? '');
	const time = `${(ms / 1000).toFixed(1)} s`;
	if (!result.isError && (!exitCode || exitCode[1] === '0')) {
		return {failed: false, line: `ok, ${time}`};
	}

	const lines = content
		.split('\n')
		.map(line => line.trim())
		.filter(line => line && !/^(EXIT_CODE: \d+|STDERR:|STDOUT:)$/.test(line));
	// Test runners and tracebacks name the cause last, tool errors first.
	const reason = result.isError
		? lines[0]
		: (lines.filter(line => /error|fail|not found/i.test(line)).at(-1) ??
			lines[0]);
	const status = exitCode ? `failed, exit ${exitCode[1]}` : 'failed';
	return {
		failed: true,
		line: toLine(`${status}, ${time}${reason ? `: ${reason}` : ''}`),
	};
}

export interface RunSummary {
	ms: number;
	turns: number;
	toolCalls: number;
	failedCalls: number;
	tokens?: number;
}

export function describeRun(run: RunSummary): string {
	const count = (n: number, noun: string) =>
		`${n} ${noun}${n === 1 ? '' : 's'}`;
	const failed = run.failedCalls > 0 ? ` (${run.failedCalls} failed)` : '';
	return [
		`${Math.round(run.ms / 1000)} s`,
		count(run.turns, 'turn'),
		count(run.toolCalls, 'tool call') + failed,
		...(run.tokens === undefined ? [] : [`${run.tokens} tokens`]),
	].join(', ');
}
