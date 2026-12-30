import {
	contextSizeFromError,
	isContextOverflowError,
} from '@/ai-sdk-client/error-handling/error-parser';
import {getAppConfig} from '@/config/index';
import {getModelVisionSupport} from '@/models/index';
import type {
	AISDKCoreTool,
	LLMChatResponse,
	LLMClient,
	Message,
	ModeOverrides,
	StreamCallbacks,
} from '@/types/core';
import {maybeAutoCompact, recordContextUsage} from './auto-compact';
import {capMessagesForModel} from './message-capping';

export interface ChatWithCompactionParams {
	client: LLMClient;
	systemMessage: Message;
	/** The conversation, without the system message. */
	messages: Message[];
	tools: Record<string, AISDKCoreTool>;
	callbacks: StreamCallbacks;
	signal?: AbortSignal;
	modeOverrides?: ModeOverrides;
	/** Sent after the history, but not part of it. */
	notice?: Message[];
	onNotify?: (message: string) => void;
	/** Called as soon as the history was compacted, before the request. */
	onCompacted?: (messages: Message[]) => void;
	loadOpenTasks?: () => Promise<string[]>;
	provider?: string;
	model?: string;
}

/**
 * Send one chat request, compacting the history first when it is too large.
 *
 * Every loop (TUI, plain, ACP, subagents) sends through here, so the check
 * always sees the tool results and attached files of the request itself. When
 * the server still answers that the context is too large, the history is
 * compacted once more and the request repeated once.
 *
 * Returns the history to continue with: the one passed in, or its compacted
 * replacement.
 */
export async function chatWithCompaction(
	params: ChatWithCompactionParams,
): Promise<{response: LLMChatResponse; messages: Message[]}> {
	const {client, systemMessage, tools, signal, notice = []} = params;
	const maxMessages = getAppConfig().sessions?.maxMessages ?? 1000;
	let messages = params.messages;

	const compact = async (error?: unknown): Promise<boolean> => {
		// Gate on the capped view, which is what the model receives. Adopt the
		// result only when compaction ran: otherwise it is the capped view
		// itself, and keeping that would discard history for good.
		const view = capMessagesForModel(messages, maxMessages);
		const compacted = await maybeAutoCompact(
			view,
			systemMessage,
			client,
			tools,
			{
				signal,
				onNotify: params.onNotify,
				provider: params.provider,
				model: params.model,
				loadOpenTasks: params.loadOpenTasks,
				force: error !== undefined,
				serverLimit: contextSizeFromError(error),
			},
		);
		if (compacted === view) return false;
		messages = compacted;
		params.onCompacted?.(messages);
		return true;
	};

	const send = async (): Promise<LLMChatResponse> => {
		const view = capMessagesForModel(messages, maxMessages);
		const response = await client.chat(
			[systemMessage, ...(await hideUnseenImages(view, client)), ...notice],
			tools,
			params.callbacks,
			signal,
			params.modeOverrides,
		);
		if (response) recordContextUsage(client, view, response);
		return response;
	};

	await compact();
	try {
		return {response: await send(), messages};
	} catch (error) {
		if (signal?.aborted || !isContextOverflowError(error)) throw error;
		if (!(await compact(error))) throw error;
		return {response: await send(), messages};
	}
}

/**
 * Replace images with a note when the model is known not to accept them, for
 * example after switching models. Servers refuse the whole request otherwise.
 * The history keeps the images for a model that can see.
 */
async function hideUnseenImages(
	messages: Message[],
	client: LLMClient,
): Promise<Message[]> {
	if (!messages.some(message => message.images?.length)) return messages;
	const support = await getModelVisionSupport(client.getCurrentModel(), {
		providerConfig: client.getProviderConfig(),
	});
	if (support !== 'no') return messages;
	return messages.map(message =>
		message.images?.length
			? {
					...message,
					images: undefined,
					content: `${message.content}\n[${message.images.length} attached image(s) not shown: this model does not accept images]`,
				}
			: message,
	);
}
