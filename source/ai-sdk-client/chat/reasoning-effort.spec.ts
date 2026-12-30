import {mkdtempSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import type {AIProviderConfig, Message} from '@/types/index';

// Before any code reads the preferences path, or the test would write to the
// user's own file.
const folder = mkdtempSync(join(tmpdir(), 'pdm-effort-'));
process.env.PDM_CONFIG_DIR = folder;
const {resetPreferencesCache, updateReasoningEffort} = await import(
	'@/config/preferences'
);
const {
	learnFromEffortError,
	resetAcceptedEfforts,
	resolveReasoningEffort,
	setAcceptedEfforts,
} = await import('./reasoning-effort.js');
const {AISDKClient} = await import('../ai-sdk-client.js');

test.beforeEach(() => {
	resetPreferencesCache();
	resetAcceptedEfforts();
	updateReasoningEffort('mine', 'model-a', null);
	updateReasoningEffort('mine', 'model-b', null);
});

const provider = (extra: Partial<AIProviderConfig> = {}): AIProviderConfig => ({
	name: 'mine',
	type: 'openai',
	models: ['model-a', 'model-b'],
	config: {baseURL: 'http://127.0.0.1:1/v1', apiKey: 'x'},
	...extra,
});

test.serial('the level comes from /effort, then tune, then the provider', t => {
	const config = provider({reasoningEfforts: {'model-a': 'low'}});
	t.is(resolveReasoningEffort(provider(), 'model-a'), undefined);
	t.is(resolveReasoningEffort(config, 'model-a'), 'low');
	t.is(
		resolveReasoningEffort(config, 'model-a', {reasoningEffort: 'high'}),
		'high',
	);
	updateReasoningEffort('mine', 'model-a', 'xhigh');
	t.is(
		resolveReasoningEffort(config, 'model-a', {reasoningEffort: 'high'}),
		'xhigh',
	);
	t.is(resolveReasoningEffort(config, 'model-b'), undefined);
	t.is(statSync(join(folder, 'pdm-preferences.json')).mode & 0o077, 0);
});

test.serial('a misspelled level in a settings file is not sent', t => {
	const reasoningEfforts = {'model-a': 'hihg'} as never;
	t.is(resolveReasoningEffort(provider({reasoningEfforts}), 'model-a'), undefined);
});

test.serial('a level the model does not have becomes the nearest lower one', t => {
	const resolve = (level: string) =>
		resolveReasoningEffort(
			provider({reasoningEfforts: {'model-a': level as never}}),
			'model-a',
		);
	setAcceptedEfforts(provider(), 'model-a', ['low', 'high', 'max']);
	t.is(resolve('xhigh'), 'high');
	t.is(resolve('medium'), 'low');
	t.is(resolve('minimal'), 'low');
	t.is(resolve('off'), 'off');
});

test.serial('refusals are read from the wording of several servers', t => {
	const messages: [string, string | undefined][] = [
		['reasoning_effort "medium" is not supported by the chat template, supported levels: off, low, high, xhigh', 'low'],
		['reasoning_effort must be low, high or max', 'low'],
		["Unsupported reasoning_effort: medium. Expected one of: 'high', 'xhigh'.", 'high'],
		["Invalid reasoning effort. Supported values are: 'none' only", undefined],
	];
	for (const [message, next] of messages) {
		resetAcceptedEfforts();
		const config = provider({reasoningEfforts: {'model-a': 'medium'}});
		t.true(learnFromEffortError(config, 'model-a', 'medium', [new Error(message)]));
		t.is(resolveReasoningEffort(config, 'model-a'), next as never, message);
	}
	t.false(
		learnFromEffortError(provider(), 'model-a', 'medium', [
			new Error('context too large'),
		]),
	);
});

/** A server whose model accepts only some levels, like llama.cpp. */
async function withServer(
	run: (config: AIProviderConfig, bodies: Record<string, unknown>[]) => Promise<void>,
	accepts: string[],
) {
	const bodies: Record<string, unknown>[] = [];
	const server = createServer((request, response) => {
		// The client also asks for the model list.
		if (request.method === 'GET') {
			response.writeHead(404).end();
			return;
		}
		let text = '';
		request.on('data', chunk => {
			text += chunk;
		});
		request.on('end', () => {
			const body = JSON.parse(text) as Record<string, unknown>;
			bodies.push(body);
			const level = body.reasoning_effort;
			if (level !== undefined && !accepts.includes(level as string)) {
				response.writeHead(400, {'content-type': 'application/json'});
				response.end(
					JSON.stringify({
						error: {
							code: 400,
							message: `reasoning_effort "${level}" is not supported by the chat template, supported levels: ${accepts.join(', ')}`,
							type: 'invalid_request_error',
						},
					}),
				);
				return;
			}
			response.writeHead(200, {'content-type': 'text/event-stream'});
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{index: 0, delta, finish_reason}]})}\n\n`;
			response.end(
				`${chunk({role: 'assistant', content: 'ok'}, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
			);
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const {port} = server.address() as AddressInfo;
	try {
		await run(
			provider({
				reasoningEfforts: {'model-a': 'medium'},
				config: {baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'x'},
			}),
			bodies,
		);
	} finally {
		server.closeAllConnections();
		server.close();
	}
}

test.serial('a refused level is replaced once and remembered', async t => {
	await withServer(async (config, bodies) => {
		const client = await AISDKClient.create(config);
		const ask = () => client.chat([{role: 'user', content: 'hi'}], {}, {});
		t.is((await ask()).choices[0]?.message.content, 'ok');
		t.deepEqual(
			bodies.map(body => body.reasoning_effort),
			['medium', 'low'],
		);
		await ask();
		t.is(bodies.length, 3);
		t.is(bodies[2]?.reasoning_effort, 'low');
		client.setModel('model-b');
		await ask();
		t.false('reasoning_effort' in (bodies[3] ?? {}));
		await client.dispose();
	}, ['low', 'high', 'xhigh']);
});

const history: Message[] = [
	{role: 'user', content: 'first'},
	{role: 'assistant', content: 'done', reasoning: 'old thoughts'},
	{role: 'user', content: 'second'},
	{
		role: 'assistant',
		content: '',
		reasoning: 'my plan',
		tool_calls: [{id: '1', function: {name: 'look', arguments: {}}}],
	},
	{role: 'tool', content: 'found', tool_call_id: '1', name: 'look'},
];

test.serial('the thinking of the current task goes back to an own server', async t => {
	await withServer(async (config, bodies) => {
		const thoughts = (index: number) =>
			(bodies[index]?.messages as {reasoning_content?: string}[]).flatMap(
				message => message.reasoning_content ?? [],
			);
		const client = await AISDKClient.create(config);
		await client.chat(history, {}, {});
		t.deepEqual(thoughts(0), ['my plan']);
		await client.dispose();

		const silent = await AISDKClient.create({...config, sendReasoning: false});
		await silent.chat(history, {}, {});
		t.deepEqual(thoughts(1), []);
		await silent.dispose();
	}, ['medium']);
});
