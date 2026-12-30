import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import {render} from 'ink-testing-library';
import React from 'react';
import {themes} from '../config/themes';
import {ThemeContext} from '../hooks/useTheme';
import {
	getProjectRoot,
	getSafeSessionCwd,
	setProjectRoot,
	setSessionCwd,
} from '../services/session-cwd';
import {
	__setClientFactoryForTesting,
	resetVisionDelegateClients,
} from '../vision/vision-delegate';
import {makePdf} from '../test-utils/make-pdf';
import type {LLMClient, Message} from '../types/core';
import {analyzeImageTool} from './analyze-image';

console.log(`\nanalyze-image.spec.tsx, ${React.version}`);

function TestThemeProvider({children}: {children: React.ReactNode}) {
	const themeContextValue = {
		currentTheme: 'tokyo-night' as const,
		colors: themes['tokyo-night'].colors,
		setCurrentTheme: () => {},
	};
	return (
		<ThemeContext.Provider value={themeContextValue}>
			{children}
		</ThemeContext.Provider>
	);
}

// A valid PNG signature followed by arbitrary bytes - readImageFile only
// checks the extension and size, not the pixel data.
const FAKE_PNG_BYTES = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

function withTempImage(run: (imagePath: string) => Promise<void> | void) {
	const testDir = mkdtempSync(join(tmpdir(), 'pdm-analyze-image-'));
	const previousCwd = getSafeSessionCwd();
	const previousRoot = getProjectRoot();
	setSessionCwd(testDir);
	setProjectRoot(testDir);

	const imagePath = join(testDir, 'screenshot.png');
	writeFileSync(imagePath, FAKE_PNG_BYTES);

	return Promise.resolve(run('screenshot.png'))
		.finally(() => {
			setSessionCwd(previousCwd);
			setProjectRoot(previousRoot);
			rmSync(testDir, {recursive: true, force: true});
		})
		.then(() => imagePath);
}

test.afterEach(() => {
	__setClientFactoryForTesting(null);
	resetVisionDelegateClients();
});

test.serial('analyze_image tool has correct name', t => {
	t.is(analyzeImageTool.name, 'analyze_image');
});

test.serial('analyze_image is read-only', t => {
	t.is(analyzeImageTool.readOnly, true);
});

test.serial('analyze_image tool has formatter and validator', t => {
	t.truthy(analyzeImageTool.formatter);
	t.truthy(analyzeImageTool.validator);
});

test.serial('validator rejects a path outside the project root', async t => {
	const result = await analyzeImageTool.validator!({path: '../outside.png'});
	t.false(result.valid);
});

test.serial('validator rejects a non-image extension', async t => {
	await withTempImage(async () => {
		const result = await analyzeImageTool.validator!({
			path: 'screenshot.png.txt',
		});
		t.false(result.valid);
		if (!result.valid) {
			t.regex(result.error, /not a supported image type/);
		}
	});
});

test.serial('validator accepts a supported image extension within the project', async t => {
	await withTempImage(async relativePath => {
		const result = await analyzeImageTool.validator!({path: relativePath});
		t.true(result.valid);
	});
});

test.serial('execute reports a clear error when the file cannot be read as an image', async t => {
	const result = await analyzeImageTool.tool.execute!(
		{path: 'does-not-exist.png'},
		{toolCallId: 'test', messages: []},
	);
	t.regex(result as string, /Could not read image/);
});

test.serial('execute returns the delegate description with attribution and timing', async t => {
	__setClientFactoryForTesting(async (provider, model) => ({
		client: {
			getCurrentModel: () => model ?? 'delegate-model',
			setModel: () => {},
			getContextSize: () => 0,
			getAvailableModels: async () => [],
			getProviderConfig: () =>
				({
					name: provider ?? 'delegate-provider',
					type: 'openai-compatible',
					models: [model ?? 'delegate-model'],
				}) as unknown as ReturnType<
					import('@/types/core').LLMClient['getProviderConfig']
				>,
			chat: async () => ({
				choices: [
					{message: {role: 'assistant' as const, content: 'a red button'}},
				],
			}),
			clearContext: async () => {},
			getTimeout: () => undefined,
		},
		actualProvider: provider ?? 'delegate-provider',
	}));

	const {updateVisionModel, clearVisionModel, resetPreferencesCache} =
		await import('@/config/preferences');
	const {mkdtempSync: mkTmp} = await import('node:fs');
	const previousDir = process.env.PDM_CONFIG_DIR;
	process.env.PDM_CONFIG_DIR = mkTmp(join(tmpdir(), 'pdm-analyze-image-cfg-'));
	resetPreferencesCache();
	updateVisionModel('delegate-provider', 'delegate-model');

	try {
		await withTempImage(async relativePath => {
			const result = (await analyzeImageTool.tool.execute!(
				{path: relativePath},
				{toolCallId: 'test', messages: []},
			)) as string;

			t.regex(result, /\[analyzed by delegate-provider\/delegate-model in/);
			t.true(result.includes('a red button'));
		});
	} finally {
		clearVisionModel();
		if (previousDir === undefined) {
			delete process.env.PDM_CONFIG_DIR;
		} else {
			process.env.PDM_CONFIG_DIR = previousDir;
		}
		resetPreferencesCache();
	}
});

test.serial('execute surfaces a clear error when no vision delegate is configured', async t => {
	const {clearVisionModel, resetPreferencesCache} = await import(
		'@/config/preferences'
	);
	const previousDir = process.env.PDM_CONFIG_DIR;
	process.env.PDM_CONFIG_DIR = mkdtempSync(
		join(tmpdir(), 'pdm-analyze-image-cfg-'),
	);
	resetPreferencesCache();
	clearVisionModel();

	try {
		await withTempImage(async relativePath => {
			const result = (await analyzeImageTool.tool.execute!(
				{path: relativePath},
				{toolCallId: 'test', messages: []},
			)) as string;

			t.regex(result, /no vision delegate is configured/i);
		});
	} finally {
		if (previousDir === undefined) {
			delete process.env.PDM_CONFIG_DIR;
		} else {
			process.env.PDM_CONFIG_DIR = previousDir;
		}
		resetPreferencesCache();
	}
});

test.serial('formatter renders the path and optional question', t => {
	const element = analyzeImageTool.formatter!(
		{path: 'shot.png', question: 'what error is shown?'},
		undefined,
	);
	const {lastFrame} = render(<TestThemeProvider>{element}</TestThemeProvider>);
	const output = lastFrame();
	t.truthy(output);
	t.regex(output!, /analyze_image/);
	t.regex(output!, /shot\.png/);
	t.regex(output!, /what error is shown\?/);
});

/** A conversation client on a local server that says what its models accept. */
async function withCurrentModel(
	inputs: string[],
	run: (client: LLMClient, sent: Message[][]) => Promise<void>,
) {
	const server = createServer((_request, response) => {
		response.writeHead(200, {'content-type': 'application/json'});
		response.end(
			JSON.stringify({
				data: [
					{id: 'current', architecture: {input_modalities: inputs}},
					{id: 'other', architecture: {input_modalities: ['text', 'image']}},
				],
			}),
		);
	});
	await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
	const sent: Message[][] = [];
	const client = {
		getCurrentModel: () => 'current',
		setModel: () => {},
		getProviderConfig: () => ({
			name: 'here',
			type: 'openai-compatible',
			models: ['current'],
			config: {
				baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
			},
		}),
		chat: async (messages: Message[]) => {
			sent.push(messages);
			return {choices: [{message: {role: 'assistant', content: 'seen'}}]};
		},
		clearContext: async () => {},
	} as unknown as LLMClient;
	__setClientFactoryForTesting(async () => ({client, actualProvider: 'here'}));

	const {resetPreferencesCache} = await import('@/config/preferences');
	const previousDir = process.env.PDM_CONFIG_DIR;
	const configDir = mkdtempSync(join(tmpdir(), 'pdm-analyze-image-cfg-'));
	process.env.PDM_CONFIG_DIR = configDir;
	resetPreferencesCache();
	try {
		await run(client, sent);
	} finally {
		if (previousDir === undefined) delete process.env.PDM_CONFIG_DIR;
		else process.env.PDM_CONFIG_DIR = previousDir;
		resetPreferencesCache();
		rmSync(configDir, {recursive: true, force: true});
		server.close();
	}
}

const callOptions = (client: LLMClient) =>
	({toolCallId: 'test', messages: [], client}) as never;

test.serial('the current model is used when its server says it can see', async t => {
	await withCurrentModel(['text', 'image'], async (client, sent) => {
		await withTempImage(async path => {
			const result = await analyzeImageTool.tool.execute!(
				{path},
				callOptions(client),
			);
			t.regex(result as string, /analyzed by here\/current/);
			t.is(sent.length, 1);
		});
	});
});

test.serial('a blind current model gets the names of models that can see', async t => {
	await withCurrentModel(['text'], async (client, sent) => {
		await withTempImage(async path => {
			const result = await analyzeImageTool.tool.execute!(
				{path},
				callOptions(client),
			);
			t.regex(result as string, /accept images: other\./);
			t.is(sent.length, 0);
		});
	});
});

test.serial('pages of a PDF are sent as images', async t => {
	await withCurrentModel(['text', 'image'], async (client, sent) => {
		await withTempImage(async () => {
			writeFileSync(
				join(getSafeSessionCwd(), 'scan.pdf'),
				makePdf([null, null, null]),
			);
			const args = {path: 'scan.pdf', pages: '2-3'};
			t.true((await analyzeImageTool.validator!(args)).valid);
			const result = await analyzeImageTool.tool.execute!(
				args,
				callOptions(client),
			);
			t.regex(result as string, /Page 2-3 of 3/);
			t.is(sent[0].flatMap(message => message.images ?? []).length, 2);
		});
	});
});
