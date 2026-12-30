/**
 * Tokenizer factory
 * Creates appropriate tokenizer based on provider and model
 */

import type {Tokenizer, TokenizerProvider} from '../types/tokenization.js';
import {AnthropicTokenizer} from './tokenizers/anthropic-tokenizer.js';
import {GenericTokenizer} from './tokenizers/generic-tokenizer.js';
import {LlamaTokenizer} from './tokenizers/llama-tokenizer.js';
import {OpenAITokenizer} from './tokenizers/openai-tokenizer.js';

/**
 * Detect provider from model ID or provider name
 */
function detectProvider(
	providerName: string,
	modelId: string,
): TokenizerProvider {
	const lowerProvider = providerName.toLowerCase();
	const lowerModel = modelId.toLowerCase();

	// Check provider name
	if (lowerProvider.includes('openai')) {
		return 'openai';
	}

	if (lowerProvider.includes('anthropic') || lowerProvider.includes('claude')) {
		return 'anthropic';
	}

	// Check model ID for common patterns
	if (lowerModel.includes('gpt') || lowerModel.includes('openai')) {
		return 'openai';
	}

	if (lowerModel.includes('claude')) {
		return 'anthropic';
	}

	// llama-tokenizer-js holds the Llama 1 and 2 vocabulary. Newer models have
	// larger ones: on 4 source files it counted 10 to 39% too many tokens for
	// Llama 3.1, Mistral 5, Qwen 3.5, Gemma 4 and gpt-oss, while o200k_base
	// stayed between 11% too few and 1% too many.
	if (
		/codellama|llama-?2(?!\d)|mixtral|mistral-?7b|phi-?3(?!\d)/.test(lowerModel)
	) {
		return 'llama';
	}

	return 'fallback';
}

/**
 * Create a tokenizer based on provider and model
 */
export function createTokenizer(
	providerName: string,
	modelId: string,
): Tokenizer {
	// Strip :cloud suffix if present (Ollama cloud models)
	const normalizedModelId =
		modelId.endsWith(':cloud') || modelId.endsWith('-cloud')
			? modelId.slice(0, -6)
			: modelId;

	const provider = detectProvider(providerName, normalizedModelId);

	switch (provider) {
		case 'openai':
			return new OpenAITokenizer(normalizedModelId);

		case 'anthropic':
			return new AnthropicTokenizer(normalizedModelId);

		case 'llama':
			return new LlamaTokenizer(normalizedModelId);

		case 'fallback':
		default:
			// Unknown provider/model: a real BPE encoding (o200k_base) is a much
			// better proxy than char/4, and it self-degrades to char/4 when
			// tiktoken can't load.
			return new GenericTokenizer();
	}
}
