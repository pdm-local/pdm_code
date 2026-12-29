import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import React from 'react';
import {renderWithTheme} from '@/test-utils/render-with-theme';
import {ProviderWizard} from './provider-wizard';
import {PROVIDER_TEMPLATES} from './templates/provider-templates';
import {buildProviderConfigObject} from './validation';

console.log('\nmodel-server-setup.spec.tsx');

const DOWN = '\u001B[B';
const ENTER = '\r';

test('a pasted address is completed to a base URL', t => {
	const template = PROVIDER_TEMPLATES.find(entry => entry.id === 'model-server');
	for (const typed of [
		'192.0.2.10:8090',
		'http://192.0.2.10:8090/',
		'http://192.0.2.10:8090/v1',
	]) {
		const {baseUrl} = template!.buildConfig({baseUrl: typed, model: 'a'});
		t.is(baseUrl, 'http://192.0.2.10:8090/v1', typed);
	}
});

test('saving keeps context windows and every other setting', t => {
	const {pdm} = buildProviderConfigObject({
		providers: [{name: 'a', models: ['m'], contextWindows: {m: 131072}}],
		otherSettings: {defaultMode: 'plan', alwaysAllow: ['read_file']},
	});
	t.deepEqual(pdm, {
		defaultMode: 'plan',
		alwaysAllow: ['read_file'],
		providers: [{name: 'a', models: ['m'], contextWindows: {m: 131072}}],
	} as unknown as typeof pdm);
});

test('a subagent model that was removed is not saved', t => {
	const {pdm} = buildProviderConfigObject({
		providers: [{name: 'a', models: ['m']}],
		subagentModel: {provider: 'a', model: 'gone'},
	});
	t.false('subagentModel' in pdm);
});

test.serial('URL, models, main model, subagent model, saved file', async t => {
	const server = createServer((req, res) => {
		if (req.url !== '/v1/models') {
			res.statusCode = 404;
			res.end();
			return;
		}
		const data = ['alpha', 'beta', 'gamma'].map(id => ({
			id,
			context_length: 131072,
		}));
		res.end(JSON.stringify({data}));
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const {port} = server.address() as AddressInfo;
	const dir = mkdtempSync(join(tmpdir(), 'pdm-model-server-'));
	const file = join(dir, 'agents.config.json');
	writeFileSync(file, JSON.stringify({pdm: {defaultMode: 'plan'}}));
	t.teardown(() => {
		server.close();
		rmSync(dir, {recursive: true, force: true});
	});

	const {stdin, lastFrame} = renderWithTheme(
		<ProviderWizard projectDir={dir} onComplete={() => {}} />,
	);
	const waitFor = async (pattern: RegExp) => {
		for (let i = 0; i < 60; i++) {
			if (pattern.test(lastFrame() ?? '')) break;
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		t.regex(lastFrame() ?? '', pattern);
		// Ink attaches a new screen's key handler just after drawing it.
		await new Promise(resolve => setTimeout(resolve, 100));
	};
	const press = async (...keys: string[]) => {
		for (const key of keys) {
			stdin.write(key);
			await new Promise(resolve => setTimeout(resolve, 60));
		}
	};

	await waitFor(/Edit this configuration/);
	await press(ENTER);
	await waitFor(/Enter the URL of a model server/);
	await press(ENTER);
	await waitFor(/Server URL/);
	await press(`127.0.0.1:${port}`, ENTER);
	await waitFor(/API key/);
	await press(ENTER);
	await waitFor(/Name for this server/);
	await press(ENTER);
	await waitFor(/alpha \(128k context\)/);
	await press('a', 'd');
	await waitFor(/Which model should lead/);
	await press(DOWN, ENTER);
	await waitFor(/Which model should the subagents use/);
	t.regex(lastFrame()!, /Same as the main model \(beta\)/);
	await press(DOWN, ENTER);
	await waitFor(/Done & Save/);
	await press(DOWN, DOWN, DOWN, ENTER);
	await waitFor(/Subagents: alpha \(model-server\)/);
	await press(ENTER);
	await waitFor(/saved|complete/i);

	t.deepEqual(JSON.parse(readFileSync(file, 'utf8')).pdm, {
		defaultMode: 'plan',
		providers: [
			{
				name: 'model-server',
				baseUrl: `http://127.0.0.1:${port}/v1`,
				models: ['beta', 'alpha', 'gamma'],
				contextWindows: {beta: 131072, alpha: 131072, gamma: 131072},
			},
		],
		subagentModel: {provider: 'model-server', model: 'alpha'},
	});
});
