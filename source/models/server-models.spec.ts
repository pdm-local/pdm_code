import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'ava';
import {
	getModelVisionSupport,
	listVisionModels,
	resolveModelContextLimit,
} from '@/models/index';
import {resetServerModelCache} from './server-models';

test.beforeEach(() => resetServerModelCache());

/** A stand-in for llama.cpp's model list. */
async function withServer(
	run: (baseUrl: string, urls: string[]) => Promise<void>,
	status = 200,
) {
	const urls: string[] = [];
	const server = createServer((request, response) => {
		if (request.url !== '/v1/models') {
			response.writeHead(404).end();
			return;
		}
		urls.push(request.url);
		response.writeHead(status, {'content-type': 'application/json'});
		response.end(
			JSON.stringify({
				data: [
					{
						id: 'some-seeing-model',
						architecture: {input_modalities: ['text', 'image']},
						context_length: 1048576,
					},
					{id: 'gemma3-blind', architecture: {input_modalities: ['text']}},
					{id: 'some-silent-model'},
					{id: 'other-engine-model', max_model_len: 40960},
				],
			}),
		);
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		await run(
			`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
			urls,
		);
	} finally {
		server.close();
	}
}

const provider = (baseUrl: string) => ({name: 's', baseUrl, models: []});

test.serial('the server says which models accept images', async t => {
	await withServer(async (baseUrl, urls) => {
		const options = {providerConfig: provider(baseUrl)};
		t.is(await getModelVisionSupport('some-seeing-model', options), 'yes');
		// The name matches a vision family, but this server loaded it without.
		t.is(await getModelVisionSupport('gemma3-blind', options), 'no');
		t.is(await getModelVisionSupport('some-silent-model', options), 'unknown');
		t.deepEqual(await listVisionModels(provider(baseUrl)), [
			'some-seeing-model',
		]);
		t.is(urls.length, 1, 'the list is asked for once');
	});
});

test.serial('a server that does not answer leaves the question open', async t => {
	await withServer(async baseUrl => {
		t.is(
			await getModelVisionSupport('another-model', {
				providerConfig: provider(baseUrl),
			}),
			'unknown',
		);
	}, 500);
});

test.serial('a hosted provider is never asked', async t => {
	t.deepEqual(await listVisionModels(provider('https://api.example.org/v1')), []);
});

test.serial('the size the server reports replaces the stored one', async t => {
	await withServer(async baseUrl => {
		const stored = {
			...provider(baseUrl),
			contextWindows: {'some-seeing-model': 131072, 'some-silent-model': 9000},
		};
		const resolve = (model: string, extra = {}) =>
			resolveModelContextLimit(model, {providerConfig: {...stored, ...extra}});

		t.deepEqual(await resolve('some-seeing-model'), {
			limit: 1048576,
			source: 'server',
		});
		t.is((await resolve('other-engine-model')).limit, 40960);
		// The server does not say: the stored size stays.
		t.is((await resolve('some-silent-model')).limit, 9000);
		// A provider-wide limit set by hand is a ceiling, not a claim.
		t.is((await resolve('some-seeing-model', {contextWindow: 65536})).limit, 65536);
		t.is((await resolve('some-seeing-model', {contextWindow: 2097152})).limit, 1048576);
	});
});

test.serial('without an answer the stored size is used', async t => {
	await withServer(async baseUrl => {
		const providerConfig = {
			...provider(baseUrl),
			contextWindows: {'some-seeing-model': 131072},
		};
		t.is(
			(await resolveModelContextLimit('some-seeing-model', {providerConfig}))
				.limit,
			131072,
		);
	}, 500);
});
