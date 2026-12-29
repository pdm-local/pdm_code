/**
 * Unified model fetching for all provider types.
 *
 * Determines the right endpoint URL, auth headers, and response parsing
 * based on the API compatibility type:
 * - openai-compatible: GET {baseUrl}/models with Bearer auth
 * - ollama: GET {baseUrl}/api/tags (no auth)
 * - anthropic: GET {baseUrl}/models with X-Api-Key header
 * - google: GET {baseUrl}/models with x-goog-api-key header
 */

import {formatError} from '@/utils/error-formatter';

export interface FetchedModel {
	id: string;
	name: string;
	/** File size, when the server says it (Ollama). */
	sizeBytes?: number;
	/** Tokens one chat gets, when the server says it (llama.cpp router). */
	contextLength?: number;
}

export interface FetchModelsResult {
	success: boolean;
	models: FetchedModel[];
	error?: string;
}

export type ApiCompatibility =
	| 'openai-compatible'
	| 'ollama'
	| 'anthropic'
	| 'google';

interface FetchModelsOptions {
	timeoutMs?: number;
}

/**
 * Fetch available models from a provider.
 * @param baseUrl The provider's base URL
 * @param apiCompatibility The API type to determine endpoint/auth/parsing
 * @param apiKey Optional API key for authentication
 * @param options Optional settings
 */
export async function fetchModels(
	baseUrl: string,
	apiCompatibility: ApiCompatibility,
	apiKey?: string,
	options: FetchModelsOptions = {},
): Promise<FetchModelsResult> {
	const {timeoutMs = 5000} = options;
	let tried = baseUrl;

	try {
		let normalizedUrl = baseUrl.trim().replace(/\/$/, '');

		// Build endpoint URL and headers based on API type
		let endpoint: string;
		const headers: Record<string, string> = {Accept: 'application/json'};

		switch (apiCompatibility) {
			case 'ollama': {
				// Ollama: GET /api/tags, strip /v1 if present
				normalizedUrl = normalizedUrl.replace(/\/v1$/, '');
				endpoint = `${normalizedUrl}/api/tags`;
				break;
			}
			case 'anthropic': {
				// Anthropic: GET {baseUrl}/models with X-Api-Key
				endpoint = `${normalizedUrl}/models`;
				if (apiKey) {
					headers['X-Api-Key'] = apiKey;
					headers['anthropic-version'] = '2023-06-01';
				}
				break;
			}
			case 'google': {
				// Google: GET {baseUrl}/models with x-goog-api-key
				endpoint = `${normalizedUrl}/models`;
				if (apiKey) {
					headers['x-goog-api-key'] = apiKey;
				}
				break;
			}
			default: {
				// OpenAI-compatible: GET {baseUrl}/models with Bearer auth
				if (normalizedUrl.endsWith('/v1')) {
					endpoint = `${normalizedUrl}/models`;
				} else if (normalizedUrl.includes('/v1/')) {
					const v1Index = normalizedUrl.indexOf('/v1/');
					normalizedUrl = normalizedUrl.substring(0, v1Index + 3);
					endpoint = `${normalizedUrl}/models`;
				} else {
					endpoint = `${normalizedUrl}/v1/models`;
				}
				if (apiKey) {
					headers.Authorization = `Bearer ${apiKey}`;
				}
				break;
			}
		}

		tried = endpoint;
		const controller = new AbortController();
		const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

		let data: unknown;
		try {
			const response = await fetch(endpoint, {
				method: 'GET',
				signal: controller.signal,
				headers,
			});

			if (!response.ok) {
				return {
					success: false,
					models: [],
					error: `Server returned ${response.status}: ${response.statusText}`,
				};
			}

			data = await response.json();
		} finally {
			clearTimeout(timeoutId);
		}

		// Parse response based on API type
		const models = parseModelsResponse(data, apiCompatibility);

		if (models.length === 0) {
			return {
				success: false,
				models: [],
				error: 'No models found',
			};
		}

		models.sort((a, b) => a.name.localeCompare(b.name));

		return {success: true, models};
	} catch (err) {
		if (err instanceof Error && err.name === 'AbortError') {
			return {
				success: false,
				models: [],
				error: `Connection timed out after ${timeoutMs / 1000} s\n${describeAddress(tried)}`,
			};
		}
		return {
			success: false,
			models: [],
			error: `${formatError(err)}${causeCode(err)}\n${describeAddress(tried)}`,
		};
	}
}

/** Node only says "fetch failed"; the reason, such as ECONNREFUSED, is in the cause. */
function causeCode(err: unknown): string {
	const cause = err instanceof Error ? err.cause : undefined;
	const code = (cause as {code?: unknown} | undefined)?.code;
	return typeof code === 'string' ? ` (${code})` : '';
}

/** The address that was asked, so a typing mistake shows. Never a password in it. */
function describeAddress(endpoint: string): string {
	try {
		const {protocol, host, pathname, port} = new URL(endpoint);
		const hint =
			protocol === 'https:' && port
				? '\nMost servers on your own network need http://, not https://.'
				: '';
		return `Tried: ${protocol}//${host}${pathname}${hint}`;
	} catch {
		return 'The address is not a valid URL.';
	}
}

function parseModelsResponse(
	data: unknown,
	apiCompatibility: ApiCompatibility,
): FetchedModel[] {
	if (!data || typeof data !== 'object') return [];

	if (apiCompatibility === 'ollama') {
		const d = data as {models?: Array<{name?: string; size?: number}>};
		if (!Array.isArray(d.models)) return [];
		return d.models
			.filter(
				(m): m is {name: string; size?: number} =>
					!!m && typeof m.name === 'string' && !!m.name.trim(),
			)
			.map(m => ({
				id: m.name.trim(),
				name: m.name.trim(),
				...(typeof m.size === 'number' ? {sizeBytes: m.size} : {}),
			}));
	}

	if (apiCompatibility === 'google') {
		const d = data as {
			models?: Array<{name?: string; displayName?: string}>;
		};
		if (!Array.isArray(d.models)) return [];
		return d.models
			.filter(
				(m): m is {name: string; displayName?: string} =>
					!!m && typeof m.name === 'string' && !!m.name.trim(),
			)
			.map(m => {
				// Google returns "models/gemini-2.0-flash", strip the prefix
				const id = m.name.replace(/^models\//, '').trim();
				return {id, name: m.displayName || id};
			});
	}

	// OpenAI-compatible and Anthropic both return { data: [{ id, ... }] }
	const d = data as {
		data?: Array<{
			id?: string;
			name?: string;
			display_name?: string;
			context_length?: unknown;
		}>;
	};
	if (!Array.isArray(d.data)) return [];
	return d.data
		.filter(
			(
				m,
			): m is {
				id: string;
				name?: string;
				display_name?: string;
				context_length?: unknown;
			} => !!m && typeof m.id === 'string' && !!m.id.trim(),
		)
		.map(m => ({
			id: m.id.trim(),
			name: m.display_name || m.name || m.id.trim(),
			...(typeof m.context_length === 'number' && m.context_length > 0
				? {contextLength: m.context_length}
				: {}),
		}));
}
