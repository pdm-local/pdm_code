import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'ava';
import {AISDKClient} from '../ai-sdk-client';

test('a streamed reply asks for token counts and returns them', async t => {
	const bodies: Array<{stream_options?: unknown}> = [];
	const server = createServer((request, response) => {
		// The client also asks for the model list.
		if (request.method === 'GET') {
			response.writeHead(404).end();
			return;
		}
		let body = '';
		request.on('data', chunk => {
			body += chunk;
		});
		request.on('end', () => {
			bodies.push(JSON.parse(body));
			const base = {id: 'x', object: 'chat.completion.chunk', created: 1};
			response.writeHead(200, {'content-type': 'text/event-stream'});
			for (const event of [
				{...base, choices: [{index: 0, delta: {content: 'hi'}}]},
				{...base, choices: [{index: 0, delta: {}, finish_reason: 'stop'}]},
				{
					...base,
					choices: [],
					usage: {prompt_tokens: 321, completion_tokens: 2, total_tokens: 323},
				},
			]) {
				response.write(`data: ${JSON.stringify(event)}\n\n`);
			}
			response.end('data: [DONE]\n\n');
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	t.teardown(() => server.close());

	const client = await AISDKClient.create({
		name: 'some-server',
		type: 'openai',
		models: ['some-model'],
		config: {
			baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
		},
	});
	t.teardown(() => client.dispose?.());
	const reply = await client.chat([{role: 'user', content: 'hello'}], {}, {});

	t.deepEqual(bodies[0].stream_options, {include_usage: true});
	t.is(reply.usage?.inputTokens, 321);
});
