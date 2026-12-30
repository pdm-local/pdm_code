import {mkdtempSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import React from 'react';
import type {MessageSubmissionOptions} from '@/types';

// The handler writes to the preferences: keep the user's own file out of it.
process.env.PDM_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'pdm-effort-'));
const {loadPreferences, resetPreferencesCache} = await import(
	'@/config/preferences'
);
resetPreferencesCache();
const {handleEffortCommand} = await import('./effort-handler.js');

const urls: string[] = [];
const server = createServer((request, response) => {
	urls.push(request.url ?? '');
	response.writeHead(200, {'content-type': 'application/json'});
	response.end(
		JSON.stringify({
			chat_template_caps: {reasoning_effort_levels: ['low', 'high', 'xhigh']},
		}),
	);
});
test.before(
	() => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)),
);
test.after.always(() => {
	server.closeAllConnections();
	server.close();
});

async function run(...command: string[]): Promise<string> {
	let shown: React.ReactNode = null;
	const {port} = server.address() as AddressInfo;
	const handled = await handleEffortCommand(command, {
		provider: 'mine',
		model: 'some-model',
		client: {
			getProviderConfig: () => ({
				name: 'mine',
				type: 'openai',
				models: ['some-model'],
				config: {baseURL: `http://127.0.0.1:${port}/v1`},
			}),
		},
		onAddToChatQueue: (node: React.ReactNode) => {
			shown = node;
		},
	} as unknown as MessageSubmissionOptions);
	if (!handled) return 'not handled';
	return React.isValidElement(shown)
		? String((shown.props as {message?: string}).message)
		: '';
}

const saved = () => loadPreferences().reasoningEfforts?.mine?.['some-model'];

test.serial('other commands are left alone', async t => {
	t.is(await run('model'), 'not handled');
});

test.serial('shows the level and what the model accepts', async t => {
	const message = await run('effort');
	t.regex(message, /own default/);
	t.regex(message, /low, high, xhigh/);
	t.true(urls[0]?.startsWith('/props?model=some-model'));
	t.true(urls[0]?.includes('autoload=false'), 'asking must not load a model');
});

test.serial('sets, replaces and resets the level', async t => {
	t.regex(await run('effort', 'XHIGH'), /now thinks at level "xhigh"/);
	t.is(saved(), 'xhigh');
	t.regex(await run('effort', 'medium'), /no level "medium", so it uses "low"/);
	t.is(saved(), 'medium');
	await run('effort', '--reset');
	t.is(saved(), undefined);
});

test.serial('refuses a word that is no level', async t => {
	t.regex(await run('effort', 'extreme'), /Unknown level "extreme"/);
	t.is(saved(), undefined);
});
