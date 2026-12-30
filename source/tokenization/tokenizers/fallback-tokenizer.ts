import type {Message} from '@/types/core';
import type {Tokenizer} from '../../types/tokenization';
import {countMessageExtras} from '../message-extras';

/**
 * Fallback tokenizer for unsupported models
 * Uses a simple character-based estimation (4 chars per token)
 */
export class FallbackTokenizer implements Tokenizer {
	private readonly CHARS_PER_TOKEN = 4;

	encode(text: string): number {
		return Math.ceil(text.length / this.CHARS_PER_TOKEN);
	}

	countTokens(message: Message): number {
		const content = message.content || '';
		const role = message.role || '';

		// Count tokens for content + a small overhead for role and formatting
		return (
			this.encode(content) +
			Math.ceil(role.length / this.CHARS_PER_TOKEN) +
			countMessageExtras(message, text => this.encode(text))
		);
	}

	getName(): string {
		return 'fallback';
	}
}
