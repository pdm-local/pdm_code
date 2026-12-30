import test from 'ava';
import {
	appendSubagentTool,
	clearAllSubagentProgress,
	updateSubagentProgressById,
} from '@/services/subagent-events';
import {createSubagentReporter} from './subagent-status.js';

const progress = (tokenCount: number, toolCallCount = 0) => ({
	subagentName: 'explore',
	status: 'running' as const,
	toolCallCount,
	turnCount: 1,
	tokenCount,
});

test.beforeEach(() => clearAllSubagentProgress());

test.serial('reports each tool a subagent uses once', t => {
	const lines: string[] = [];
	const report = createSubagentReporter(line => lines.push(line), 0);
	updateSubagentProgressById('a', progress(0));
	appendSubagentTool('a', 'read_file');
	report(1000);
	appendSubagentTool('a', 'find_files');
	report(2000);
	report(3000);

	t.deepEqual(lines, ['  explore: read_file', '  explore: find_files']);
});

test.serial('says once a minute that a quiet subagent is still working', t => {
	const lines: string[] = [];
	const report = createSubagentReporter(line => lines.push(line), 0);
	updateSubagentProgressById('a', progress(0, 2));
	report(1000);
	updateSubagentProgressById('a', progress(1500, 2));
	report(59_000);
	report(60_000);
	report(61_000);
	report(120_000);

	t.deepEqual(lines, [
		'  explore: still working after 1 min, 2 tool calls, 1500 tokens',
		'  explore: still working after 2 min, 2 tool calls, 1500 tokens',
	]);
});

test.serial('ignores subagents that ran before', t => {
	const lines: string[] = [];
	updateSubagentProgressById('old', progress(10));
	appendSubagentTool('old', 'read_file');
	const report = createSubagentReporter(line => lines.push(line), 0);
	report(60_000);

	t.deepEqual(lines, []);
});
