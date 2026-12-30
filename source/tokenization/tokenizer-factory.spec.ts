/**
 * Tests for tokenizer-factory.ts
 */

import test from 'ava';
import {createTokenizer} from './tokenizer-factory.js';
import {AnthropicTokenizer} from './tokenizers/anthropic-tokenizer.js';
import {GenericTokenizer} from './tokenizers/generic-tokenizer.js';
import {LlamaTokenizer} from './tokenizers/llama-tokenizer.js';
import {OpenAITokenizer} from './tokenizers/openai-tokenizer.js';

console.log(`\ntokenizer-factory.spec.ts`);

// Test createTokenizer with OpenAI provider detection
test('createTokenizer detects OpenAI from provider name', t => {
	const tokenizer = createTokenizer('openai', 'custom-model');
	t.true(tokenizer instanceof OpenAITokenizer);
	t.is(tokenizer.getName(), 'openai-custom-model');
});

test('createTokenizer detects OpenAI from GPT model name', t => {
	const tokenizer = createTokenizer('custom', 'gpt-4-turbo');
	t.true(tokenizer instanceof OpenAITokenizer);
});

test('createTokenizer detects OpenAI from model name with openai keyword', t => {
	const tokenizer = createTokenizer('custom', 'openai-model');
	t.true(tokenizer instanceof OpenAITokenizer);
});

// Test createTokenizer with Anthropic provider detection
test('createTokenizer detects Anthropic from provider name', t => {
	const tokenizer = createTokenizer('anthropic', 'custom-model');
	t.true(tokenizer instanceof AnthropicTokenizer);
});

test('createTokenizer detects Anthropic from provider name with claude keyword', t => {
	const tokenizer = createTokenizer('claude-provider', 'model');
	t.true(tokenizer instanceof AnthropicTokenizer);
});

test('createTokenizer detects Anthropic from claude model name', t => {
	const tokenizer = createTokenizer('custom', 'claude-3-opus');
	t.true(tokenizer instanceof AnthropicTokenizer);
});

// Test createTokenizer with Llama provider detection
for (const model of [
	'codellama-7b',
	'llama-2-13b',
	'llama2:7b',
	'mixtral-8x7b',
	'mistral-7b',
	'phi-3',
]) {
	test(`createTokenizer uses the Llama 2 vocabulary for ${model}`, t => {
		t.true(createTokenizer('custom', model) instanceof LlamaTokenizer);
	});
}

// Their vocabularies are far larger than Llama 2's, which overcounts them.
for (const model of [
	'llama3.1-8b',
	'mistral5-nano-95b',
	'qwen3.5-9b',
	'gemma4-12b',
	'deepseek-coder',
	'llama-4-scout',
]) {
	test(`createTokenizer uses o200k for ${model}`, t => {
		t.is(createTokenizer('ollama', model).getName(), 'generic-o200k');
	});
}

// Test createTokenizer with fallback
test('createTokenizer returns GenericTokenizer for unknown provider', t => {
	const tokenizer = createTokenizer('unknown', 'unknown-model');
	t.true(tokenizer instanceof GenericTokenizer);
	if (tokenizer.free) {
		tokenizer.free();
	}
});

// Test cloud suffix stripping
test('createTokenizer strips :cloud suffix from model name', t => {
	const tokenizer = createTokenizer('ollama', 'llama-2:cloud');
	t.true(tokenizer instanceof LlamaTokenizer);
	t.is(tokenizer.getName(), 'llama-llama-2');
});

test('createTokenizer strips -cloud suffix from model name', t => {
	const tokenizer = createTokenizer('ollama', 'llama-2-cloud');
	t.true(tokenizer instanceof LlamaTokenizer);
	t.is(tokenizer.getName(), 'llama-llama-2');
});

// Test case insensitivity
test('createTokenizer is case insensitive for provider detection', t => {
	const tokenizer = createTokenizer('OPENAI', 'model');
	t.true(tokenizer instanceof OpenAITokenizer);
});

test('createTokenizer is case insensitive for model detection', t => {
	const tokenizer = createTokenizer('custom', 'GPT-4-TURBO');
	t.true(tokenizer instanceof OpenAITokenizer);
});
