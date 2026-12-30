import {getAppConfig} from '@/config/index';
import {
	COMPACT_KEEP_RECENT_SHARE,
	COMPACT_MAX_PERCENT,
	COMPACT_MID_TASK_EXTRA_PERCENT,
	COMPACT_OWN_SERVER_TOKENS,
	COMPACT_REPLY_RESERVE_SHARE,
	COMPACT_REPLY_RESERVE_TOKENS,
	COMPACT_RETRY_GROWTH_SHARE,
	COMPACT_TRANSCRIPT_SHARE,
	MAX_TOOL_RESULT_CHARS,
} from '@/constants';
import {getModelContextLimit, getSessionContextLimit} from '@/models/index';
import {createTokenizer} from '@/tokenization/index';
import type {CompressionMode, CompressionStrategy} from '@/types/config';
import type {
	AISDKCoreTool,
	LLMChatResponse,
	LLMClient,
	Message,
} from '@/types/core';
import type {Tokenizer} from '@/types/tokenization';
import {calculateToolDefinitionsTokensFromDefs} from '@/usage/calculator';
import {getLogger} from '@/utils/logging';
import {compressionBackup} from './compression-backup';
import {findRecentStart, summariseWithLLM} from './llm-summariser';
import {compressMessages} from './message-compression';
import {filterModelFacing} from './message-visibility';
import {createSessionOverride} from './session-override';
import {truncateToolResult} from './truncate-tool-result';
import {isLocalURL} from './url-utils';

export interface AutoCompactSessionOverrides {
	enabled: boolean | null;
	threshold: number | null;
	mode: CompressionMode | null;
	strategy: CompressionStrategy | null;
}

// Session overrides for auto-compact. `threshold` is clamped to 50-95.
const autoCompactSession = {
	enabled: createSessionOverride<boolean>(),
	threshold: createSessionOverride<number>(value =>
		value !== null ? Math.max(50, Math.min(95, value)) : null,
	),
	mode: createSessionOverride<CompressionMode>(),
	strategy: createSessionOverride<CompressionStrategy>(),
};

// Legacy object-style accessor (read by useAppHandlers + performAutoCompact).
export const autoCompactSessionOverrides: AutoCompactSessionOverrides =
	new Proxy({} as AutoCompactSessionOverrides, {
		get(_target, prop) {
			if (prop === 'enabled') return autoCompactSession.enabled.get();
			if (prop === 'threshold') return autoCompactSession.threshold.get();
			if (prop === 'mode') return autoCompactSession.mode.get();
			if (prop === 'strategy') return autoCompactSession.strategy.get();
			return undefined;
		},
		set(_target, prop, value) {
			if (prop === 'enabled') autoCompactSession.enabled.set(value);
			else if (prop === 'threshold') autoCompactSession.threshold.set(value);
			else if (prop === 'mode') autoCompactSession.mode.set(value);
			else if (prop === 'strategy') autoCompactSession.strategy.set(value);
			return true;
		},
	});

/** What the last request to a client told us about the context. */
interface ClientContextState {
	/** Last message of the history covered by `tokens`. */
	anchor?: Message;
	/** Tokens the server reported for everything up to `anchor`. */
	tokens?: number;
	/** The model takes no native tools: their text is in the system message. */
	toolsDisabled?: boolean;
	/** Set when a compaction stayed over the limit: next try at this size. */
	retryAt?: number;
}

const contextStates = new WeakMap<LLMClient, ClientContextState>();

function contextState(client: LLMClient): ClientContextState {
	let state = contextStates.get(client);
	if (!state) {
		state = {};
		contextStates.set(client, state);
	}
	return state;
}

/**
 * Remember the server's token count for the request that just finished, which
 * is exact, so only messages added later have to be estimated. `messages` is
 * the history that was sent.
 */
export function recordContextUsage(
	client: LLMClient,
	messages: Message[],
	response: Pick<LLMChatResponse, 'usage' | 'toolsDisabled'>,
): void {
	const state = contextState(client);
	const input = response.usage?.inputTokens;
	const usable = typeof input === 'number' && Number.isFinite(input);
	state.anchor = usable ? messages.at(-1) : undefined;
	state.tokens = usable ? input : undefined;
	state.toolsDisabled = response.toolsDisabled;
}

export interface AutoCompactOptions {
	/** Compact whatever the size: the server refused the last request. */
	force?: boolean;
	/** Context size the server named when it refused. */
	serverLimit?: number | null;
	/** Unfinished task list items to repeat in the summary. */
	loadOpenTasks?: () => Promise<string[]>;
}

/** Whether the newest message is a tool result, so a task is under way. */
function isMidTask(messages: Message[]): boolean {
	return messages.at(-1)?.role === 'tool' || messages.at(-2)?.role === 'tool';
}

/**
 * Bring a compacted history under `maxTokens` by cutting its longest tool
 * results. Needed on small context windows, where the messages that stay word
 * for word can fill the window alone.
 */
function shortenToolResults(
	messages: Message[],
	count: (messages: Message[]) => number,
	maxTokens: number,
): Message[] {
	let result = messages;
	for (
		let cap = MAX_TOOL_RESULT_CHARS / 2;
		cap >= 500 && count(result) > maxTokens;
		cap /= 2
	) {
		result = messages.map(message =>
			message.role === 'tool' &&
			(message.content.length > cap || message.structuredContent !== undefined)
				? {
						...message,
						content: truncateToolResult(message.content, cap),
						structuredContent: undefined,
					}
				: message,
		);
	}
	return result;
}

/** Most tokens a turn may start with, whatever the size of the window. */
function tokenCeiling(maxTokens: number | undefined, client?: LLMClient) {
	if (maxTokens !== undefined) return maxTokens || Infinity;
	const baseUrl = client?.getProviderConfig?.().config?.baseURL;
	return baseUrl && isLocalURL(baseUrl) ? COMPACT_OWN_SERVER_TOKENS : Infinity;
}

/**
 * Perform auto-compact on messages (async)
 * Returns compressed messages if compression was performed, null otherwise.
 *
 * Runs on the history about to be sent. The user's threshold applies when a
 * turn starts; in the middle of a task it waits longer
 * (COMPACT_MID_TASK_EXTRA_PERCENT), and room for the reply always stays free.
 *
 * When `strategy` resolves to 'llm' and a client is provided, the compressible
 * segment is replaced by a single synthetic message generated by the model.
 * Falls back to the mechanical path on any LLM error.
 *
 * `nativeTools` are the tool definitions sent to the model out-of-band (native
 * tool calling). They occupy context but live outside the message list, so the
 * estimate adds their cost. Pass `{}`/undefined under XML/JSON fallback, where
 * the definitions are already inside `systemMessage`.
 */
export async function performAutoCompact(
	messages: Message[],
	systemMessage: Message,
	provider: string,
	model: string,
	config: {
		enabled: boolean;
		threshold: number;
		maxTokens?: number;
		mode: CompressionMode;
		strategy?: CompressionStrategy;
		notifyUser: boolean;
	},
	onNotify?: (message: string) => void,
	client?: LLMClient,
	nativeTools?: Record<string, AISDKCoreTool>,
	signal?: AbortSignal,
	options: AutoCompactOptions = {},
): Promise<Message[] | null> {
	const enabled = autoCompactSessionOverrides.enabled ?? config.enabled;
	if (signal?.aborted || !enabled) {
		return null;
	}

	const threshold = autoCompactSessionOverrides.threshold ?? config.threshold;
	const mode = autoCompactSessionOverrides.mode ?? config.mode;
	const strategy: CompressionStrategy =
		autoCompactSessionOverrides.strategy ?? config.strategy ?? 'llm';

	// Get context limit: session override takes priority
	let contextLimit: number | null = getSessionContextLimit();
	if (contextLimit === null) {
		try {
			contextLimit = await getModelContextLimit(model, {
				providerConfig: client?.getProviderConfig(),
			});
		} catch {
			contextLimit = null;
		}
	}
	if (options.serverLimit) {
		contextLimit = Math.min(contextLimit ?? Infinity, options.serverLimit);
	}
	if ((!contextLimit && !options.force) || signal?.aborted) {
		return null;
	}

	let tokenizer: Tokenizer;
	try {
		tokenizer = createTokenizer(provider, model);
	} catch {
		return null;
	}

	try {
		const state = client ? contextState(client) : {};
		// Native tool definitions occupy context but aren't in the message list
		// (under XML/JSON fallback they are already baked into systemMessage).
		const fixedTokens =
			tokenizer.countTokens(systemMessage) +
			(nativeTools && !state.toolsDisabled
				? calculateToolDefinitionsTokensFromDefs(nativeTools, tokenizer)
				: 0);
		// Display-only notices never reach the provider, so they don't count,
		// but they stay in `messages`, which the UI renders.
		const count = (list: Message[]) =>
			filterModelFacing(list).reduce(
				(sum, message) => sum + tokenizer.countTokens(message),
				fixedTokens,
			);

		const estimate = count(messages);
		let totalTokens = estimate;
		const anchorIndex = state.anchor ? messages.lastIndexOf(state.anchor) : -1;
		if (anchorIndex >= 0 && state.tokens !== undefined) {
			const reported =
				state.tokens + count(messages.slice(anchorIndex + 1)) - fixedTokens;
			// A server that reports only the uncached part of the prompt would
			// make a full context look empty.
			if (reported > estimate / 2) totalTokens = reported;
		}

		// A server that refused a request we thought would fit has less room
		// than we were told, or we counted too little.
		const windowLimit = options.force
			? Math.min(contextLimit ?? Infinity, totalTokens)
			: (contextLimit as number);
		// A ceiling in tokens works like a smaller window, so that what stays
		// word for word shrinks with it.
		const limit = Math.min(
			windowLimit,
			tokenCeiling(config.maxTokens, client) / (threshold / 100),
		);
		const reserve = Math.min(
			COMPACT_REPLY_RESERVE_TOKENS,
			limit * COMPACT_REPLY_RESERVE_SHARE,
		);
		const hardLimit = limit - reserve;
		const percentLimit = isMidTask(messages)
			? Math.max(
					threshold,
					Math.min(
						COMPACT_MAX_PERCENT,
						threshold + COMPACT_MID_TASK_EXTRA_PERCENT,
					),
				)
			: threshold;
		const trigger = Math.min((percentLimit / 100) * limit, hardLimit);

		if (!options.force) {
			if (totalTokens < trigger) {
				state.retryAt = undefined;
				return null;
			}
			if (state.retryAt !== undefined && totalTokens < state.retryAt) {
				return null;
			}
		}

		const usagePercentage = Math.round((totalTokens / windowLimit) * 100);
		const notify = config.notifyUser ? onNotify : undefined;
		const keepRecentTokens = limit * COMPACT_KEEP_RECENT_SHARE;
		compressionBackup.storeBackup(messages);

		let compacted: Message[] | null = null;
		let label = '';

		// LLM strategy: ask the model to summarise the older messages. Any
		// failure falls through to the mechanical path, so a transient model
		// issue never blocks compaction.
		if (strategy === 'llm' && client) {
			notify?.('auto-compacting context...');
			compacted = await summariseWithLLM({
				messages,
				systemMessage,
				client,
				tokenizer,
				keepRecentTokens,
				maxTranscriptTokens: Math.floor(limit * COMPACT_TRANSCRIPT_SHARE),
				openTasks: await options.loadOpenTasks?.().catch(() => []),
				signal,
			}).catch(() => null);
			label = ' (LLM summary)';
			if (signal?.aborted) {
				return null;
			}
		}

		if (!compacted) {
			label = '';
			compacted = compressMessages(messages, tokenizer, {
				mode,
				keepRecentMessages:
					messages.length -
					findRecentStart(messages, tokenizer, {keepRecentTokens}),
			}).compressedMessages.filter(message => message.role !== 'system');
		}

		// The estimate runs up to 11% low on some models, so aim below the limit.
		compacted = shortenToolResults(compacted, count, hardLimit * 0.9);

		const compactedTokens = count(compacted);
		if (compactedTokens >= estimate) {
			// Nothing to gain, for example one message that fills the window.
			state.retryAt = totalTokens + limit * COMPACT_RETRY_GROWTH_SHARE;
			return null;
		}
		state.anchor = undefined;
		state.retryAt =
			compactedTokens >= trigger
				? compactedTokens + limit * COMPACT_RETRY_GROWTH_SHARE
				: undefined;

		const reduction = Math.round(
			(1 - compactedTokens / Math.max(1, totalTokens)) * 100,
		);
		notify?.(
			`Context at ${usagePercentage}% capacity - auto-compacting${label}...\n\nContext Compacted: ${Math.round(totalTokens).toLocaleString()} tokens → ${compactedTokens.toLocaleString()} tokens (${reduction}% reduction)`,
		);

		return compacted;
	} finally {
		tokenizer.free?.();
	}
}

export async function maybeAutoCompact(
	messages: Message[],
	systemMessage: Message,
	client: LLMClient,
	nativeTools?: Record<string, AISDKCoreTool>,
	options?: {
		signal?: AbortSignal;
		onNotify?: (message: string) => void;
		// Callers that already track the active provider/model (the TUI reads
		// them from app state) pass them explicitly. Everything else derives
		// them from the client.
		provider?: string;
		model?: string;
	} & AutoCompactOptions,
): Promise<Message[]> {
	if (options?.signal?.aborted) {
		return messages;
	}

	const autoCompactConfig = getAppConfig().autoCompact;
	if (!autoCompactConfig) {
		return messages;
	}

	try {
		const compressed = await performAutoCompact(
			messages,
			systemMessage,
			options?.provider ?? client.getProviderConfig().name,
			options?.model ?? client.getCurrentModel(),
			autoCompactConfig,
			options?.onNotify,
			client,
			nativeTools,
			options?.signal,
			options,
		);
		return compressed ?? messages;
	} catch (error) {
		getLogger().debug('auto-compact failed; leaving history unchanged', error);
		return messages;
	}
}

// Set session override for auto-compact enabled state
export function setAutoCompactEnabled(enabled: boolean | null): void {
	autoCompactSession.enabled.set(enabled);
}

// Set session override for auto-compact threshold
export function setAutoCompactThreshold(threshold: number | null): void {
	autoCompactSession.threshold.set(threshold);
}

// Set session override for auto-compact mode
export function setAutoCompactMode(mode: CompressionMode | null): void {
	autoCompactSession.mode.set(mode);
}

// Set session override for auto-compact strategy
export function setAutoCompactStrategy(
	strategy: CompressionStrategy | null,
): void {
	autoCompactSession.strategy.set(strategy);
}

// Reset all session overrides
export function resetAutoCompactSession(): void {
	autoCompactSession.enabled.reset();
	autoCompactSession.threshold.reset();
	autoCompactSession.mode.reset();
	autoCompactSession.strategy.reset();
}
