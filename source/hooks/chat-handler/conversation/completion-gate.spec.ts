import test from 'ava';
import {isInternalWalkthroughMessage} from '@/artifacts/walkthrough-lifecycle';
import type {Task, TaskStatus} from '@/tools/tasks/types';
import type {ToolCall} from '@/types/core';
import {
	createCompletionGate,
	isInternalCompletionMessage,
	isTestCommand,
	MAX_OPEN_TASK_NUDGES,
	observeCompletionTool,
	takeCompletionNudge,
} from './completion-gate';

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
	id: name,
	function: {name, arguments: args},
});

const task = (title: string, status: TaskStatus): Task => ({
	id: title,
	title,
	status,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
});

test('a turn with nothing open and nothing edited ends', t => {
	t.is(takeCompletionNudge(createCompletionGate(), []), null);
});

test('open tasks send the model back, naming them', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('write_tasks'));
	const nudge = takeCompletionNudge(gate, [
		task('Fix tests', 'completed'),
		task('Add --since', 'in_progress'),
		task('Write FIXES.md', 'pending'),
	]);
	t.is(nudge?.reason, 'open-tasks');
	t.true(nudge?.message.content.includes('2 unfinished'));
	t.true(nudge?.message.content.includes('[in_progress] Add --since'));
	t.true(nudge?.message.content.includes('[pending] Write FIXES.md'));
	t.false(nudge?.message.content.includes('Fix tests'));
});

test('open-task nudges stop at the cap so a stuck model still ends', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('write_tasks'));
	const open = [task('Never done', 'pending')];
	for (let i = 0; i < MAX_OPEN_TASK_NUDGES; i++) {
		t.is(takeCompletionNudge(gate, open)?.reason, 'open-tasks');
	}
	t.is(takeCompletionNudge(gate, open), null);
});

test('tasks left from an earlier turn do not block an unrelated question', t => {
	t.is(
		takeCompletionNudge(createCompletionGate(), [task('Old', 'pending')]),
		null,
	);
});

test('an edit with no test run after it asks for tests once', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('string_replace'));
	t.is(takeCompletionNudge(gate, [])?.reason, 'untested-edits');
	t.is(takeCompletionNudge(gate, []), null);
});

test('a test run after the last edit satisfies the gate', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('write_file'));
	observeCompletionTool(
		gate,
		call('execute_bash', {command: 'python3 -m unittest discover -s tests'}),
	);
	t.is(takeCompletionNudge(gate, []), null);
});

test('an edit after the test run counts again', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('execute_bash', {command: 'pnpm test'}));
	observeCompletionTool(gate, call('diff_edit'));
	t.is(takeCompletionNudge(gate, [])?.reason, 'untested-edits');
});

test('an ordinary shell command is not a test run', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('write_file'));
	observeCompletionTool(gate, call('execute_bash', {command: 'ls -la'}));
	t.is(takeCompletionNudge(gate, [])?.reason, 'untested-edits');
});

test('open tasks come before the test question', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('write_tasks'));
	observeCompletionTool(gate, call('write_file'));
	t.is(
		takeCompletionNudge(gate, [task('Next', 'pending')])?.reason,
		'open-tasks',
	);
	t.is(takeCompletionNudge(gate, [])?.reason, 'untested-edits');
});

test('isTestCommand knows the common runners', t => {
	for (const command of [
		'pytest -q',
		'python3 -m unittest discover -s tests',
		'pnpm test',
		'npm run test',
		'yarn test',
		'go test ./...',
		'cargo test',
		'npx vitest run',
		'make check',
	]) {
		t.true(isTestCommand(command), command);
	}
	for (const command of ['ls', 'cat test_money.py', 'git status', 'pnpm build']) {
		t.false(isTestCommand(command), command);
	}
});

test('nudges are internal messages that sessions skip', t => {
	const gate = createCompletionGate();
	observeCompletionTool(gate, call('write_file'));
	const nudge = takeCompletionNudge(gate, []);
	t.truthy(nudge);
	t.true(isInternalCompletionMessage(nudge!.message));
	t.true(isInternalWalkthroughMessage(nudge!.message));
	t.false(isInternalCompletionMessage({role: 'user', content: 'hi'}));
});
