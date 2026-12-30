/**
 * Ask an OpenAI-compatible server on the user's own network what its models
 * can do: whether they accept images, and how many tokens one chat may use.
 * llama.cpp's router lists `architecture: {input_modalities: ['text',
 * 'image']}` and `context_length` for every model in `/v1/models`; vLLM calls
 * the second one `max_model_len`. models.dev cannot know either: both depend
 * on how the server was started.
 */

import {request} from 'undici';
import {isLocalURL} from '@/utils/url-utils';
import type {VisionSupport} from './models-types.js';

const LIST_TIMEOUT_MS = 4000;
/** How long an answer, or a failure to get one, is reused. */
const ANSWER_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 30_000;

interface ListedModel {
	id?: unknown;
	architecture?: {input_modalities?: unknown};
	context_length?: unknown;
	max_model_len?: unknown;
}

interface ServedModel {
	/** Null when the server did not say. */
	vision: VisionSupport | null;
	contextLength: number | null;
}

const lists = new Map<
	string,
	{expires: number; models: Promise<Map<string, ServedModel>>}
>();

/** Exposed for tests, which ask a different fake server each time. */
export function resetServerModelCache(): void {
	lists.clear();
}

async function fetchList(
	baseUrl: string,
	apiKey?: string,
): Promise<Map<string, ServedModel>> {
	const response = await request(`${baseUrl.replace(/\/+$/, '')}/models`, {
		headers: apiKey ? {authorization: `Bearer ${apiKey}`} : {},
		signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
	});
	if (response.statusCode !== 200) {
		await response.body.dump();
		throw new Error(`HTTP ${response.statusCode}`);
	}
	const {data} = (await response.body.json()) as {data?: ListedModel[]};
	const models = new Map<string, ServedModel>();
	for (const model of Array.isArray(data) ? data : []) {
		if (typeof model?.id !== 'string') continue;
		const inputs = model.architecture?.input_modalities;
		const context = model.context_length ?? model.max_model_len;
		models.set(model.id, {
			vision: Array.isArray(inputs)
				? inputs.includes('image')
					? 'yes'
					: 'no'
				: null,
			contextLength:
				typeof context === 'number' && context > 0 ? context : null,
		});
	}
	return models;
}

/** The models of this server; empty when it is not the user's own. */
async function listModels(
	baseUrl: string | undefined,
	apiKey?: string,
): Promise<Map<string, ServedModel>> {
	if (!baseUrl || !isLocalURL(baseUrl)) return new Map();
	const known = lists.get(baseUrl);
	if (known && known.expires > Date.now()) return known.models;

	const entry = {
		expires: Date.now() + ANSWER_TTL_MS,
		models: fetchList(baseUrl, apiKey).catch(() => {
			entry.expires = Date.now() + FAILURE_TTL_MS;
			return new Map<string, ServedModel>();
		}),
	};
	lists.set(baseUrl, entry);
	return entry.models;
}

/**
 * Thinking levels the model's chat template accepts, as llama.cpp reports them.
 * Null when the server does not say, or has not loaded the model: asking must
 * not make it load one.
 */
export async function getServerEffortLevels(
	baseUrl: string | undefined,
	model: string,
	apiKey?: string,
): Promise<string[] | null> {
	if (!baseUrl || !isLocalURL(baseUrl)) return null;
	try {
		const root = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
		const query = new URLSearchParams({model, autoload: 'false'});
		const response = await request(`${root}/props?${query}`, {
			headers: apiKey ? {authorization: `Bearer ${apiKey}`} : {},
			signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
		});
		const answer = (await response.body.json()) as {
			chat_template_caps?: {reasoning_effort_levels?: unknown};
		};
		const levels = answer.chat_template_caps?.reasoning_effort_levels;
		return Array.isArray(levels)
			? levels.filter(level => typeof level === 'string')
			: null;
	} catch {
		return null;
	}
}

/** Null when the server did not say, which is not the same as "no". */
export async function getServerVisionCapability(
	baseUrl: string | undefined,
	model: string,
	apiKey?: string,
): Promise<VisionSupport | null> {
	return (await listModels(baseUrl, apiKey)).get(model)?.vision ?? null;
}

/** Tokens one chat may use on this server, null when it did not say. */
export async function getServerContextLength(
	baseUrl: string | undefined,
	model: string,
	apiKey?: string,
): Promise<number | null> {
	return (await listModels(baseUrl, apiKey)).get(model)?.contextLength ?? null;
}

/** Names of the models on this server that accept images. */
export async function listServerVisionModels(
	baseUrl: string | undefined,
	apiKey?: string,
): Promise<string[]> {
	return [...(await listModels(baseUrl, apiKey))]
		.filter(([, model]) => model.vision === 'yes')
		.map(([id]) => id);
}
