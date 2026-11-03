import type {Task} from '@/tools/tasks/types';
import type {Message, ToolCall} from '@/types/core';

/**
 * The completion gate: what the loop checks before it lets a turn end.
 *
 * A turn ends when the model answers with text and no tool calls. Local
 * models do that at the first natural stopping point, often after the
 * first of several steps (tests green, summary written, steps 3 to 7 of the
 * user's task never started). Before the loop accepts that ending it asks
 * the gate for a nudge:
 *
 * - open tasks: the model worked its task list this turn (called
 *   `write_tasks`) and the list still has `pending` or `in_progress`
 *   entries. The nudge names them. Tasks left over from an earlier turn
 *   never block an unrelated question. Capped at
 *   MAX_OPEN_TASK_NUDGES per user turn, so a model that will not or cannot
 *   finish still stops.
 * - announced action: the reply ends by announcing a next step ("Let me
 *   create a task list and fix them.") but made no tool call, so nothing
 *   happens. Local models do this often. Capped at MAX_ANNOUNCED_NUDGES.
 * - untested edits: files were changed and no test command ran after the
 *   last change. Asked once per user turn.
 *
 * Nudges are internal loop messages (see isInternalCompletionMessage): they
 * are kept out of saved sessions and never mistaken for the user speaking.
 */

const INTERNAL_COMPLETION_PREFIX = '<pdm-internal-completion>';
const INTERNAL_COMPLETION_SUFFIX = '</pdm-internal-completion>';

export const MAX_OPEN_TASK_NUDGES = 3;
export const MAX_ANNOUNCED_NUDGES = 3;

// "Let me ...", "I'll ...", "Now I will ...": a promise of a next step. Only
// the last sentence counts, so a summary that mentions what was done earlier
// does not trip it. "Let me know" is a sign-off, not a step.
const NEXT_STEP =
	/\b(let me|let's|i'll|i will|i'm going to|i am going to|i need to|next,? i)\b/i;
const SIGN_OFF = /\blet me know\b/i;

const EDIT_TOOLS = new Set([
	'write_file',
	'string_replace',
	'diff_edit',
	'file_op',
]);

// A shell command that runs a test suite. Matches the common runners and the
// package-manager `test` scripts; anything else counts as an ordinary command.
const TEST_COMMAND =
	/\b(pytest|unittest|tox|nox|jest|vitest|mocha|ava|phpunit|rspec|ctest)\b|\b(go|cargo|dotnet|mvn|gradle|gradlew|deno|bun|swift|mix|zig)\s+test\b|\b(npm|pnpm|yarn)\s+(run\s+)?test\b|\bmake\s+(test|check)\b/;

export interface CompletionGate {
	tasksWritten: boolean;
	editedSinceTests: boolean;
	testNudgeSent: boolean;
	openTaskNudges: number;
	announcedNudges: number;
}

export function createCompletionGate(): CompletionGate {
	return {
		tasksWritten: false,
		editedSinceTests: false,
		testNudgeSent: false,
		openTaskNudges: 0,
		announcedNudges: 0,
	};
}

export function isTestCommand(command: string): boolean {
	return TEST_COMMAND.test(command);
}

/**
 * True when a reply ends by announcing a step it has not taken: the last
 * sentence promises an action, or the reply ends with a colon. A question
 * to the user is a real stop.
 */
export function announcesNextStep(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed || trimmed.endsWith('?')) return false;
	if (trimmed.endsWith(':')) return true;
	const sentences = trimmed.split(/(?<=[.!])\s+/);
	const last = sentences.at(-1) ?? '';
	return NEXT_STEP.test(last) && !SIGN_OFF.test(last);
}

/** Record a tool call that succeeded. */
export function observeCompletionTool(
	gate: CompletionGate,
	toolCall: ToolCall,
): void {
	const name = toolCall.function.name;
	if (name === 'write_tasks') {
		gate.tasksWritten = true;
		return;
	}
	if (EDIT_TOOLS.has(name)) {
		gate.editedSinceTests = true;
		return;
	}
	if (name === 'execute_bash') {
		const command = toolCall.function.arguments.command;
		if (typeof command === 'string' && isTestCommand(command)) {
			gate.editedSinceTests = false;
		}
	}
}

function internal(text: string): Message {
	return {
		role: 'user',
		content: `${INTERNAL_COMPLETION_PREFIX}\n${text}\n${INTERNAL_COMPLETION_SUFFIX}`,
	};
}

export interface CompletionNudge {
	reason: 'open-tasks' | 'announced-action' | 'untested-edits';
	message: Message;
}

/**
 * The nudge the model gets instead of ending its turn, or null to let it end.
 * Open tasks come first: finishing the work matters more than testing a part
 * of it. `finalText` is the reply that would end the turn. Mutates the gate's
 * counters.
 */
export function takeCompletionNudge(
	gate: CompletionGate,
	tasks: Task[],
	finalText = '',
): CompletionNudge | null {
	const open = tasks.filter(task => task.status !== 'completed');
	if (
		gate.tasksWritten &&
		open.length > 0 &&
		gate.openTaskNudges < MAX_OPEN_TASK_NUDGES
	) {
		gate.openTaskNudges++;
		const list = open
			.map(task => `- [${task.status}] ${task.title}`)
			.join('\n');
		return {
			reason: 'open-tasks',
			message: internal(
				`Your task list still has ${open.length} unfinished task(s):\n${list}\n\n` +
					'Do not stop yet. Continue with the next unfinished task now, using tools, and mark each one completed with write_tasks when it is done. ' +
					'If a task truly cannot be done, mark it completed and say why in your final answer.',
			),
		};
	}
	if (
		gate.announcedNudges < MAX_ANNOUNCED_NUDGES &&
		announcesNextStep(finalText)
	) {
		gate.announcedNudges++;
		return {
			reason: 'announced-action',
			message: internal(
				'You described your next step but made no tool call, so nothing happened and your turn would end here. ' +
					'Do that step now by calling the tool. If you are actually finished, reply with only your final answer.',
			),
		};
	}
	if (gate.editedSinceTests && !gate.testNudgeSent) {
		gate.testNudgeSent = true;
		return {
			reason: 'untested-edits',
			message: internal(
				'You changed files and have not run the tests since the last change. ' +
					'If this project has tests, run them now and report the real numbers from the output. If it has none, say so in one line. Do not repeat your previous answer.',
			),
		};
	}
	return null;
}

export function isInternalCompletionMessage(message: Message): boolean {
	return (
		message.role === 'user' &&
		typeof message.content === 'string' &&
		message.content.startsWith(INTERNAL_COMPLETION_PREFIX)
	);
}
