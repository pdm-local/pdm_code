/**
 * Ask an OpenAI-compatible server on the user's own network which of its
 * models accept images. llama.cpp's router, for one, lists for every model
 * `architecture: {input_modalities: ['text', 'image']}` in `/v1/models`.
 * models.dev cannot know this: whether a local model sees images depends on
 * whether the server loaded its vision file.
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
}

const lists = new Map<
	string,
	{expires: number; models: Promise<Map<string, VisionSupport>>}
>();

/** Exposed for tests, which ask a different fake server each time. */
export function resetServerModalityCache(): void {
	lists.clear();
}

async function fetchList(
	baseUrl: string,
	apiKey?: string,
): Promise<Map<string, VisionSupport>> {
	const response = await request(`${baseUrl.replace(/\/+$/, '')}/models`, {
		headers: apiKey ? {authorization: `Bearer ${apiKey}`} : {},
		signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
	});
	if (response.statusCode !== 200) {
		await response.body.dump();
		throw new Error(`HTTP ${response.statusCode}`);
	}
	const {data} = (await response.body.json()) as {data?: ListedModel[]};
	const support = new Map<string, VisionSupport>();
	for (const model of Array.isArray(data) ? data : []) {
		const inputs = model?.architecture?.input_modalities;
		if (typeof model?.id === 'string' && Array.isArray(inputs)) {
			support.set(model.id, inputs.includes('image') ? 'yes' : 'no');
		}
	}
	return support;
}

/** Models on this server that said whether they accept images. */
async function listSupport(
	baseUrl: string | undefined,
	apiKey?: string,
): Promise<Map<string, VisionSupport>> {
	if (!baseUrl || !isLocalURL(baseUrl)) return new Map();
	const known = lists.get(baseUrl);
	if (known && known.expires > Date.now()) return known.models;

	const entry = {
		expires: Date.now() + ANSWER_TTL_MS,
		models: fetchList(baseUrl, apiKey).catch(() => {
			entry.expires = Date.now() + FAILURE_TTL_MS;
			return new Map<string, VisionSupport>();
		}),
	};
	lists.set(baseUrl, entry);
	return entry.models;
}

/** Null when the server did not say, which is not the same as "no". */
export async function getServerVisionCapability(
	baseUrl: string | undefined,
	model: string,
	apiKey?: string,
): Promise<VisionSupport | null> {
	return (await listSupport(baseUrl, apiKey)).get(model) ?? null;
}

/** Names of the models on this server that accept images. */
export async function listServerVisionModels(
	baseUrl: string | undefined,
	apiKey?: string,
): Promise<string[]> {
	return [...(await listSupport(baseUrl, apiKey))]
		.filter(([, support]) => support === 'yes')
		.map(([id]) => id);
}
