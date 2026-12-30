import type {LLMClient, Message} from '@/types/core';
import type {Tokenizer} from '@/types/tokenization';
import {
	COMPRESSION_CONSTANTS,
	describeDroppedImages,
} from './message-compression';
import {isModelFacing} from './message-visibility';
import {truncateToolResult} from './truncate-tool-result';

export interface SummariseWithLLMParams {
	messages: Message[];
	systemMessage: Message;
	client: LLMClient;
	tokenizer: Tokenizer;
	/** At least this many of the newest messages stay word for word. */
	keepRecentMessages?: number;
	/** Keep more than that while they fit in this many tokens. */
	keepRecentTokens?: number;
	/** Cut the text to summarise to this many tokens, so the request fits. */
	maxTranscriptTokens?: number;
	/** Unfinished items of the task list, repeated below the summary. */
	openTasks?: string[];
	signal?: AbortSignal;
}

// How much of one message the summariser reads. Both keep the start and the
// end: a result cut to its start loses exactly what a command prints last.
const TRANSCRIPT_TOOL_RESULT_CHARS = 4000;
const TRANSCRIPT_REASONING_CHARS = 1500;

const SUMMARISER_SYSTEM_PROMPT = `You compact coding-agent conversations without losing information that future turns will need.

Output a single markdown summary of the segment below. Use exactly these sections, omit any that are empty:

## Context
One or two sentences: what the user is working on and the current state.

## User requests
Every instruction the user gave that still applies, in order, in the user's own words (shortened if long). Include limits and preferences ("do not touch X"). Copy this section forward from an earlier <conversation-summary>.

## Decisions
Choices made by the user or agent that should not be revisited (libraries, approaches, naming, architecture, scope cuts). One bullet each, with the reason if stated.

## Files modified
Each touched file as a bullet: \`path/to/file\`, short description of what changed.

## Findings
Facts learned from files, commands and searches that the task needs: exact values, names, line numbers, error messages. Say which file or command each one came from, and copy this section forward from an earlier <conversation-summary>.

## Tools used
Notable tool invocations and their outcomes (commands run, searches performed, errors encountered). Skip trivial reads.

## Open questions / TODO
Anything unresolved, blocked, or explicitly deferred.

Rules:
- Be terse. Every sentence must add information a future turn needs.
- Preserve exact identifiers (file paths, function names, error messages, version numbers).
- Do not invent details. If something is uncertain, omit it. Name what was looked at but cut from the segment ("read b.ts, value not visible").
- Do not address the user. Write in third person.
- Output only the summary, no preamble or sign-off.`;

/**
 * Index where the newest messages, kept word for word, begin.
 *
 * Starts from `keepRecentMessages` and keeps adding older messages while they
 * fit in `keepRecentTokens`. The boundary never lands on a `tool` message: a
 * tool result whose owning assistant(tool_calls) turn was
 * summarised away is an orphan. OpenAI-compatible providers reject that
 * sequence, or, worse, answer with an empty completion.
 */
export function findRecentStart(
	messages: Message[],
	tokenizer: Tokenizer,
	options: {keepRecentMessages?: number; keepRecentTokens?: number} = {},
): number {
	const {
		keepRecentMessages = COMPRESSION_CONSTANTS.DEFAULT_KEEP_RECENT_MESSAGES,
		keepRecentTokens = 0,
	} = options;
	let start = Math.max(0, messages.length - keepRecentMessages);
	let used = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		used += tokenizer.countTokens(messages[i]);
		if (used > keepRecentTokens) break;
		start = Math.min(start, i);
	}
	// Drop the results along with a call that did not fit, when enough remains.
	let after = start;
	while (messages[after]?.role === 'tool') {
		after++;
	}
	if (messages.length - after >= keepRecentMessages) {
		return after;
	}
	while (start > 0 && messages[start]?.role === 'tool') {
		start--;
	}
	return start;
}

/** Cut the middle out of a transcript that would not fit the model itself. */
function fitTranscript(
	transcript: string,
	tokenizer: Tokenizer,
	maxTokens?: number,
): string {
	if (maxTokens === undefined) return transcript;
	const tokens = tokenizer.encode(transcript);
	if (tokens <= maxTokens) return transcript;
	return truncateToolResult(
		transcript,
		Math.floor((transcript.length * maxTokens) / tokens),
	);
}

/**
 * Summarise the compressible portion of a conversation using the active LLM.
 *
 * Splits `messages` into a compressible segment and a tail of recent messages
 * (kept verbatim), asks the model to produce a structured summary of the
 * compressible segment, then returns `[summary, ...recent]`. The system
 * message is intentionally not included in the return value, the chat
 * handler re-injects it on each call.
 *
 * Returns null when there is nothing meaningful to summarise (segment empty
 * or model returned an empty response).
 */
export async function summariseWithLLM(
	params: SummariseWithLLMParams,
): Promise<Message[] | null> {
	const {
		messages,
		systemMessage,
		client,
		tokenizer,
		keepRecentMessages,
		keepRecentTokens,
		maxTranscriptTokens,
		openTasks = [],
		signal,
	} = params;

	const splitIndex = findRecentStart(messages, tokenizer, {
		keepRecentMessages,
		keepRecentTokens,
	});

	const compressible: Message[] = [];
	const recent: Message[] = [];

	for (let i = 0; i < messages.length; i++) {
		const msg = messages[i];
		if (msg.role === 'system') continue;
		if (i >= splitIndex) {
			recent.push(msg);
		} else if (isModelFacing(msg)) {
			compressible.push(msg);
		}
		// Display-only notices inside the compressed segment are dropped, not
		// summarised: they were never in the provider payload, and folding them
		// into the summary would smuggle harness chrome back into context as a
		// real `user` message. Notices in `recent` are kept verbatim and stay
		// filtered at conversion time.
	}

	if (compressible.length === 0) {
		return null;
	}

	const transcript = fitTranscript(
		serialiseTranscript(compressible),
		tokenizer,
		maxTranscriptTokens,
	);

	const summariserMessages: Message[] = [
		{role: 'system', content: SUMMARISER_SYSTEM_PROMPT},
		{
			role: 'user',
			content: `Summarise the following conversation segment.\n\nOriginal task context (system prompt, for reference only):\n<original-system>\n${truncate(systemMessage.content || '', 1500)}\n</original-system>\n\nConversation segment to compact:\n<segment>\n${transcript}\n</segment>`,
		},
	];

	let response;
	try {
		response = await client.chat(summariserMessages, {}, {}, signal);
	} catch {
		return null;
	}

	const summaryContent = response?.choices?.[0]?.message?.content?.trim();
	if (!summaryContent) {
		return null;
	}

	const taskNote =
		openTasks.length > 0
			? `\n\nOpen items on the task list:\n${openTasks.map(task => `- ${task}`).join('\n')}`
			: '';
	const summaryMessage: Message = {
		role: 'user',
		content: `<conversation-summary>\n${summaryContent}\n</conversation-summary>${taskNote}\n\n(The above is an automated summary of earlier conversation. File contents and command output from before it are gone: when you need a detail it does not state, read the file or run the command again, never guess. Continue from the most recent message.)`,
	};

	// Recompute token count to verify we actually saved space; if the
	// summary is somehow larger than the original, return null so the
	// caller falls back to mechanical.
	const originalTokens = compressible.reduce(
		(sum, msg) => sum + tokenizer.countTokens(msg),
		0,
	);
	const summaryTokens = tokenizer.countTokens(summaryMessage);
	if (summaryTokens >= originalTokens) {
		return null;
	}

	return [summaryMessage, ...recent];
}

function serialiseTranscript(messages: Message[]): string {
	const lines: string[] = [];
	for (const msg of messages) {
		if (msg.role === 'user') {
			lines.push(`## user\n${msg.content || ''}${describeDroppedImages(msg)}`);
		} else if (msg.role === 'assistant') {
			const parts: string[] = [];
			// Models often state what they found only while thinking.
			if (msg.reasoning) {
				parts.push(
					`[thinking]\n${truncateToolResult(msg.reasoning, TRANSCRIPT_REASONING_CHARS)}`,
				);
			}
			if (msg.content) parts.push(msg.content);
			if (msg.tool_calls && msg.tool_calls.length > 0) {
				const calls = msg.tool_calls
					.map(tc => {
						const args =
							typeof tc.function.arguments === 'string'
								? tc.function.arguments
								: JSON.stringify(tc.function.arguments);
						return `- ${tc.function.name}(${truncate(args, 400)})`;
					})
					.join('\n');
				parts.push(`[tool calls]\n${calls}`);
			}
			lines.push(`## assistant\n${parts.join('\n\n')}`);
		} else if (msg.role === 'tool') {
			lines.push(
				`## tool: ${msg.name ?? 'unknown'}\n${truncateToolResult(msg.content || '', TRANSCRIPT_TOOL_RESULT_CHARS)}`,
			);
		}
	}
	return lines.join('\n\n');
}

function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	return `${text.slice(0, max)}... [truncated ${text.length - max} chars]`;
}
