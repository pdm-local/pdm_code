import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'ava';
import {fetchModels} from './fetch-models';

console.log('\nfetch-models.spec.ts');

/** A server that accepts the connection and never answers. */
async function silentServer(): Promise<{port: number; close: () => void}> {
	const server = createServer(() => {});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	return {
		port: (server.address() as AddressInfo).port,
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}

test('a timeout names the address, without a password in it', async t => {
	const {port, close} = await silentServer();
	t.teardown(close);
	const {error} = await fetchModels(
		`http://127.0.0.1:${port}/v1`,
		'openai-compatible',
		'made-up-key',
		{timeoutMs: 100},
	);
	t.is(
		error,
		`Connection timed out after 0.1 s\nTried: http://127.0.0.1:${port}/v1/models`,
	);
	const withPassword = await fetchModels(
		`http://user:made-up@127.0.0.1:${port}/v1`,
		'openai-compatible',
	);
	t.notRegex(withPassword.error ?? '', /Tried:.*made-up/);
});

test('a refused connection gives its reason', async t => {
	const {port, close} = await silentServer();
	close();
	const {error} = await fetchModels(
		`http://127.0.0.1:${port}/v1`,
		'openai-compatible',
	);
	t.regex(error ?? '', /ECONNREFUSED/);
	t.regex(error ?? '', /Tried: http:/);
});

test('https on a private port gets a hint', async t => {
	const {port, close} = await silentServer();
	t.teardown(close);
	const {error} = await fetchModels(
		`https://127.0.0.1:${port}/v1`,
		'openai-compatible',
		undefined,
		{timeoutMs: 1000},
	);
	t.regex(error ?? '', /need http:\/\/, not https/);
});
