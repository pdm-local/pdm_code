import test from 'ava';
import {parseAPIError} from '@/ai-sdk-client/error-handling/error-parser';
import {
	resetSessionContextLimit,
	setSessionContextLimit,
} from '@/models/index';
import type {LLMClient, Message} from '@/types/core';
import {resetAutoCompactSession, setAutoCompactEnabled} from './auto-compact';
import {chatWithCompaction} from './chat-with-compaction';

test.beforeEach(() => {
	resetAutoCompactSession();
	resetSessionContextLimit();
});
test.after.always(() => {
	resetAutoCompactSession();
	resetSessionContextLimit();
});

const SYSTEM: Message = {role: 'system', content: 'sys'};
const OVERFLOW =
	'request (9000 tokens) exceeds the available context size (8192 tokens), try increasing it';

const history = (): Message[] => [
	{role: 'user', content: 'alpha beta gamma delta '.repeat(1000)},
	{role: 'assistant', content: 'alpha beta gamma delta '.repeat(1000)},
	{role: 'assistant', content: 'fine'},
	{role: 'user', content: 'next question'},
];

/** Refuses the first `refusals` requests that carry the real system message. */
function makeClient(refusals: number, message = `Context too large: ${OVERFLOW}`) {
	const requests: Message[][] = [];
	const client = {
		getCurrentModel: () => 'some-model',
		getProviderConfig: () => ({name: 'some-server'}),
		chat: async (messages: Message[]) => {
			if (messages[0] !== SYSTEM) {
				return {choices: [{message: {role: 'assistant', content: 'summary'}}]};
			}
			requests.push(messages);
			if (requests.length <= refusals) throw new Error(message);
			return {choices: [{message: {role: 'assistant', content: 'answer'}}]};
		},
	} as unknown as LLMClient;
	return {client, requests};
}

const send = (client: LLMClient, messages: Message[]) =>
	chatWithCompaction({
		client,
		systemMessage: SYSTEM,
		messages,
		tools: {},
		callbacks: {},
	});

test.serial('sends a history that fits unchanged', async t => {
	setSessionContextLimit(100_000);
	const messages = history();
	const {client, requests} = makeClient(0);
	const result = await send(client, messages);
	t.is(result.messages, messages);
	t.is(requests.length, 1);
});

test.serial('compacts before the request, not after the reply', async t => {
	setSessionContextLimit(9000);
	const messages = history();
	const {client, requests} = makeClient(0);
	const result = await send(client, messages);
	t.not(result.messages, messages);
	t.is(requests.length, 1);
	t.regex(requests[0][1].content, /summary/);
	t.is(requests[0].at(-1)?.content, 'next question');
});

test.serial('compacts and retries once when the server says it does not fit', async t => {
	setSessionContextLimit(100_000);
	const {client, requests} = makeClient(1);
	const result = await send(client, history());
	t.is(requests.length, 2);
	t.is(result.response.choices[0].message.content, 'answer');
	t.true(requests[1][1].content.length < 1000);
});

test.serial('shows the error when the retry does not fit either', async t => {
	setSessionContextLimit(100_000);
	const {client, requests} = makeClient(9);
	await t.throwsAsync(() => send(client, history()), {
		message: /Context too large/,
	});
	t.is(requests.length, 2);
});

test.serial('does not retry other errors, or when compaction is off', async t => {
	setSessionContextLimit(100_000);
	const other = makeClient(1, 'Connection failed');
	await t.throwsAsync(() => send(other.client, history()));
	t.is(other.requests.length, 1);

	setAutoCompactEnabled(false);
	const off = makeClient(1);
	await t.throwsAsync(() => send(off.client, history()));
	t.is(off.requests.length, 1);
});

test('the llama.cpp refusal is recognised after error parsing', t => {
	t.regex(
		parseAPIError(new Error(`400 Bad Request: ${OVERFLOW}`)),
		/exceeds the available context size/,
	);
});
