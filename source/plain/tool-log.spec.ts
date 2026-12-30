import test from 'ava';
import {describeCall, describeResult, describeRun} from './tool-log.js';

const call = (name: string, args: Record<string, unknown>) => ({
	id: '1',
	function: {name, arguments: args},
});
const result = (content: string, isError = false) => ({
	tool_call_id: '1',
	role: 'tool' as const,
	name: 'x',
	content,
	isError,
});

test('names the command, path or search of a call', t => {
	t.is(
		describeCall(call('execute_bash', {command: 'python3 -m unittest'})),
		'execute_bash python3 -m unittest',
	);
	t.is(describeCall(call('read_file', {path: 'a.ts'})), 'read_file a.ts');
	t.is(describeCall(call('write_tasks', {tasks: []})), 'write_tasks');
});

test('never prints the text written to a file', t => {
	const line = describeCall(
		call('write_file', {content: 'private text', path: 'notes.md'}),
	);
	t.is(line, 'write_file notes.md');
});

test('keeps a call on one line of at most 160 characters', t => {
	const line = describeCall(
		call('execute_bash', {command: `cat <<E\n${'word '.repeat(100)}\nE`}),
	);
	t.is(line.length, 160);
	t.false(line.includes('\n'));
	t.true(line.endsWith('…'));
});

test('reads arguments that arrive as text', t => {
	const textCall = {
		id: '1',
		function: {name: 'read_file', arguments: '{"path":"a.ts"}'},
	};
	t.is(describeCall(textCall as never), 'read_file a.ts');
	const broken = {id: '1', function: {name: 'read_file', arguments: '{"pa'}};
	t.is(describeCall(broken as never), 'read_file');
});

for (const command of [
	'API_TOKEN=made-up-value ./deploy',
	'login --password made-up-value',
	'curl -H "Authorization: Bearer made-up-value" http://192.0.2.1',
	"curl -H 'X-Api-Key: made-up-value' http://192.0.2.1",
	'curl http://user:made-up-value@192.0.2.1/',
]) {
	test(`hides the secret in: ${command}`, t => {
		const line = describeCall(call('execute_bash', {command}));
		t.false(line.includes('made-up-value'), line);
		t.true(line.includes('[REDACTED]'), line);
	});
}

test('tells a failed command from a good one', t => {
	t.deepEqual(describeResult(result('EXIT_CODE: 0\nfine'), 1234), {
		failed: false,
		line: 'ok, 1.2 s',
	});
	t.deepEqual(
		describeResult(
			result('EXIT_CODE: 1\nSTDERR:\n\nTraceback (most recent call last):\n  x\nValueError: bad\nSTDOUT:\n'),
			100,
		),
		{failed: true, line: 'failed, exit 1, 0.1 s: ValueError: bad'},
	);
});

test('shows the reason of a tool error', t => {
	t.deepEqual(describeResult(result('Error: no such file\nmore', true), 0), {
		failed: true,
		line: 'failed, 0.0 s: Error: no such file',
	});
});

test('a file that mentions an exit code is not a failure', t => {
	t.false(describeResult(result('1: EXIT_CODE: 1'), 0).failed);
});

test('sums up the run', t => {
	t.is(
		describeRun({
			ms: 65_000,
			turns: 3,
			toolCalls: 7,
			failedCalls: 1,
			tokens: 4200,
		}),
		'65 s, 3 turns, 7 tool calls (1 failed), 4200 tokens',
	);
	t.is(
		describeRun({ms: 900, turns: 1, toolCalls: 0, failedCalls: 0}),
		'1 s, 1 turn, 0 tool calls',
	);
});
