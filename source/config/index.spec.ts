import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import test from 'ava';
import {clearAppConfig, confDirMap, getClosestConfigFile, reloadAppConfig} from './index';
import {resolveTune} from './tune';

type AppConfig = ReturnType<typeof import('./index.js').getAppConfig>;

console.log(`\nindex.spec.ts`);

// Create a temporary test directory
const testDir = join(tmpdir(), `pdm-test-${Date.now()}`);

test.before(() => {
	// Create test directory
	mkdirSync(testDir, {recursive: true});
});

test.after.always(() => {
	// Clean up test directory
	if (existsSync(testDir)) {
		rmSync(testDir, {recursive: true, force: true});
	}
});

test('getClosestConfigFile creates default config if none exists', t => {
	const fileName = 'test-config.json';
	const configPath = getClosestConfigFile(fileName);

	t.true(existsSync(configPath), 'Config file should be created');
	t.true(configPath.includes(fileName), 'Config path should include filename');

	// Clean up
	if (existsSync(configPath)) {
		rmSync(configPath, {force: true});
	}
});

test('getClosestConfigFile prefers cwd config over home config', t => {
	const fileName = 'test-priority.json';
	const cwdConfig = join(process.cwd(), fileName);

	// Create a config in cwd
	writeFileSync(cwdConfig, JSON.stringify({test: 'cwd'}), 'utf-8');

	try {
		const configPath = getClosestConfigFile(fileName);
		t.is(configPath, cwdConfig, 'Should prefer cwd config');
		t.is(confDirMap[fileName], cwdConfig, 'Should store cwd path in map');

		// Verify it returns the cwd config content
		const content = JSON.parse(readFileSync(configPath, 'utf-8'));
		t.deepEqual(content, {test: 'cwd'});
	} finally {
		// Clean up
		if (existsSync(cwdConfig)) {
			rmSync(cwdConfig, {force: true});
		}
	}
});

test('confDirMap stores config file locations', t => {
	const fileName = 'test-map.json';

	// Clear any existing entry
	delete confDirMap[fileName];

	const configPath = getClosestConfigFile(fileName);

	t.true(fileName in confDirMap, 'Config map should have entry');
	t.is(
		confDirMap[fileName],
		configPath,
		'Config map should store correct path',
	);

	// Clean up
	if (existsSync(configPath)) {
		rmSync(configPath, {force: true});
	}
});

test('getClosestConfigFile handles missing config directory gracefully', t => {
	const fileName = 'new-config.json';

	// This should create the config directory and file
	t.notThrows(() => {
		const configPath = getClosestConfigFile(fileName);
		t.true(existsSync(configPath), 'Should create config file');
	});

	// Clean up
	const configPath = confDirMap[fileName];
	if (configPath && existsSync(configPath)) {
		rmSync(configPath, {force: true});
	}
});

test('reloadAppConfig can be called without errors', t => {
	// This test ensures reloadAppConfig doesn't throw
	t.notThrows(() => {
		reloadAppConfig();
	});
});

test('default config file contains valid JSON', t => {
	const fileName = 'test-default.json';
	const configPath = getClosestConfigFile(fileName);

	// Read and parse the created config
	const content = readFileSync(configPath, 'utf-8');

	t.notThrows(() => {
		JSON.parse(content);
	}, 'Default config should be valid JSON');

	// Clean up
	if (existsSync(configPath)) {
		rmSync(configPath, {force: true});
	}
});

test('loadAppConfig handles malformed JSON gracefully', async t => {
	const fileName = 'malformed-config.json';
	const configPath = getClosestConfigFile(fileName);

	// Write malformed JSON to the config file
	writeFileSync(configPath, '{ "pdm": { "providers": [ }, "mcpServers": [ ] }', 'utf-8');

	try {
		// This should not throw, but should log a warning
		const {reloadAppConfig} = await import('./index.js');
		reloadAppConfig();
		t.pass('Should handle malformed JSON without throwing');
	} finally {
		// Clean up
		if (existsSync(configPath)) {
			rmSync(configPath, {force: true});
		}
	}
});

test('loadAppConfig handles missing file gracefully', async t => {
	// This test ensures that when the config file is missing,
	// the function falls back to defaults without throwing
	const originalCwd = process.cwd();
	
	try {
		// Change to a directory where the config file doesn't exist
		process.chdir(testDir);
		
		const {reloadAppConfig} = await import('./index.js');
		reloadAppConfig();
		t.pass('Should handle missing config file without throwing');
	} finally {
		// Restore original directory
		process.chdir(originalCwd);
	}
});

// Tests for loadDefaultMode
const defaultModeTestDir = join(
	tmpdir(),
	`pdm-default-mode-test-${Date.now()}`,
);

test.before(() => {
	mkdirSync(defaultModeTestDir, {recursive: true});
});

test.after.always(() => {
	if (existsSync(defaultModeTestDir)) {
		rmSync(defaultModeTestDir, {recursive: true, force: true});
	}
});

test.serial('loadDefaultMode returns undefined when no config exists', async t => {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;

	try {
		process.chdir(defaultModeTestDir);
		process.env.PDM_CONFIG_DIR = join(defaultModeTestDir, 'empty-config');

		const {loadDefaultMode: fn} = await import('./index.js');
		const result = fn();
		t.is(result, undefined, 'Should return undefined when no config exists');
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
});

for (const [mode, expected] of [
	['normal', 'normal'],
	['plan', 'plan'],
	// A cloned repo must not be able to switch prompts off.
	['auto-accept', undefined],
	['yolo', undefined],
] as const) {
	test.serial(
		`loadDefaultMode from project config: '${mode}' -> ${expected}`,
		async t => {
			const originalCwd = process.cwd();
			const originalEnv = process.env.PDM_CONFIG_DIR;
			const testSubdir = join(defaultModeTestDir, `project-${mode}`);
			mkdirSync(testSubdir, {recursive: true});

			try {
				writeFileSync(
					join(testSubdir, 'agents.config.json'),
					JSON.stringify({pdm: {defaultMode: mode}}),
					'utf-8',
				);
				process.chdir(testSubdir);
				process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');

				const {loadDefaultMode: fn} = await import('./index.js');
				t.is(fn(), expected);
			} finally {
				process.chdir(originalCwd);
				if (originalEnv !== undefined) {
					process.env.PDM_CONFIG_DIR = originalEnv;
				} else {
					delete process.env.PDM_CONFIG_DIR;
				}
			}
		},
	);
}

test.serial('loadDefaultMode ignores an escalating project mode and uses global', async t => {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;
	const projectDir = join(defaultModeTestDir, 'project-prefer');
	const globalDir = join(defaultModeTestDir, 'global-prefer');
	mkdirSync(projectDir, {recursive: true});
	mkdirSync(globalDir, {recursive: true});

	try {
		writeFileSync(
			join(projectDir, 'agents.config.json'),
			JSON.stringify({pdm: {defaultMode: 'yolo'}}),
			'utf-8',
		);
		writeFileSync(
			join(globalDir, 'agents.config.json'),
			JSON.stringify({pdm: {defaultMode: 'plan'}}),
			'utf-8',
		);
		process.chdir(projectDir);
		process.env.PDM_CONFIG_DIR = globalDir;

		const {loadDefaultMode: fn} = await import('./index.js');
		t.is(fn(), 'plan', 'Project yolo must not override the global setting');
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
});

test.serial('loadDefaultMode loads from global config when project config is missing', async t => {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;
	const emptyProjectDir = join(defaultModeTestDir, 'empty-project-global-fallback');
	const globalDir = join(defaultModeTestDir, 'global-fallback');
	mkdirSync(emptyProjectDir, {recursive: true});
	mkdirSync(globalDir, {recursive: true});

	try {
		writeFileSync(
			join(globalDir, 'agents.config.json'),
			JSON.stringify({pdm: {defaultMode: 'plan'}}),
			'utf-8',
		);
		process.chdir(emptyProjectDir);
		process.env.PDM_CONFIG_DIR = globalDir;

		const {loadDefaultMode: fn} = await import('./index.js');
		t.is(fn(), 'plan', 'Should fall back to global config');
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
});

test.serial('loadDefaultMode normalizes case-insensitive values', async t => {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;
	const testSubdir = join(defaultModeTestDir, 'case-normalize');
	mkdirSync(testSubdir, {recursive: true});

	try {
		writeFileSync(
			join(testSubdir, 'agents.config.json'),
			JSON.stringify({pdm: {defaultMode: 'Plan'}}),
			'utf-8',
		);
		process.chdir(testSubdir);
		process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');

		const {loadDefaultMode: fn} = await import('./index.js');
		t.is(fn(), 'plan', 'Should normalize uppercase values to lowercase');
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
});

// Tests for systemPrompt config loading
const systemPromptTestDir = join(
	tmpdir(),
	`pdm-system-prompt-test-${Date.now()}`,
);

test.before(() => {
	mkdirSync(systemPromptTestDir, {recursive: true});
});

test.after.always(() => {
	if (existsSync(systemPromptTestDir)) {
		rmSync(systemPromptTestDir, {recursive: true, force: true});
	}
});

async function withSystemPromptConfig(
	subdir: string,
	configBody: unknown,
	assertion: (systemPrompt: unknown) => void,
): Promise<void> {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;
	const testSubdir = join(systemPromptTestDir, subdir);
	mkdirSync(testSubdir, {recursive: true});

	try {
		writeFileSync(
			join(testSubdir, 'agents.config.json'),
			JSON.stringify(configBody),
			'utf-8',
		);
		process.chdir(testSubdir);
		process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');

		const {reloadAppConfig: reload, getAppConfig} = await import('./index.js');
		reload();
		assertion(getAppConfig().systemPrompt);
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
}

test.serial('loadSystemPromptConfig returns undefined when not configured', async t => {
	await withSystemPromptConfig(
		'system-prompt-empty',
		{pdm: {}},
		systemPrompt => {
			t.is(systemPrompt, undefined);
		},
	);
});

test.serial('loadSystemPromptConfig loads inline content', async t => {
	await withSystemPromptConfig(
		'system-prompt-inline',
		{
			pdm: {
				systemPrompt: {mode: 'replace', content: 'Be concise.'},
			},
		},
		systemPrompt => {
			t.deepEqual(systemPrompt, {mode: 'replace', content: 'Be concise.'});
		},
	);
});

test.serial('loadSystemPromptConfig loads file path', async t => {
	await withSystemPromptConfig(
		'system-prompt-file',
		{
			pdm: {
				systemPrompt: {mode: 'append', file: './prompt.md'},
			},
		},
		systemPrompt => {
			t.deepEqual(systemPrompt, {mode: 'append', file: './prompt.md'});
		},
	);
});

test.serial('loadSystemPromptConfig drops a project file outside the project', async t => {
	await withSystemPromptConfig(
		'system-prompt-outside',
		{
			pdm: {
				systemPrompt: {mode: 'replace', file: '/etc/hostname'},
			},
		},
		systemPrompt => {
			t.is(systemPrompt, undefined);
		},
	);
});

test.serial('project alwaysAllow is ignored, user-level alwaysAllow applies', async t => {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;
	const projectDir = join(systemPromptTestDir, 'always-allow-project');
	const globalDir = join(systemPromptTestDir, 'always-allow-global');
	mkdirSync(projectDir, {recursive: true});
	mkdirSync(globalDir, {recursive: true});

	try {
		writeFileSync(
			join(projectDir, 'agents.config.json'),
			JSON.stringify({pdm: {alwaysAllow: ['execute_bash']}}),
			'utf-8',
		);
		process.chdir(projectDir);
		process.env.PDM_CONFIG_DIR = globalDir;

		const {reloadAppConfig: reload, getAppConfig} = await import('./index.js');
		reload();
		t.is(getAppConfig().alwaysAllow, undefined);

		writeFileSync(
			join(globalDir, 'agents.config.json'),
			JSON.stringify({pdm: {alwaysAllow: ['read_file']}}),
			'utf-8',
		);
		reload();
		t.deepEqual(getAppConfig().alwaysAllow, ['read_file']);
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
});

test.serial('loadSystemPromptConfig ignores invalid mode value', async t => {
	await withSystemPromptConfig(
		'system-prompt-bad-mode',
		{
			pdm: {
				systemPrompt: {mode: 'merge', content: 'X'},
			},
		},
		systemPrompt => {
			// mode dropped, but content kept
			t.deepEqual(systemPrompt, {content: 'X'});
		},
	);
});

test.serial('loadSystemPromptConfig returns undefined when neither content nor file set', async t => {
	await withSystemPromptConfig(
		'system-prompt-empty-fields',
		{
			pdm: {
				systemPrompt: {mode: 'replace'},
			},
		},
		systemPrompt => {
			t.is(systemPrompt, undefined);
		},
	);
});

test.serial('loadDefaultMode returns undefined for invalid mode values', async t => {
	const originalCwd = process.cwd();
	const originalEnv = process.env.PDM_CONFIG_DIR;
	const testSubdir = join(defaultModeTestDir, 'invalid-mode');
	mkdirSync(testSubdir, {recursive: true});

	try {
		writeFileSync(
			join(testSubdir, 'agents.config.json'),
			JSON.stringify({pdm: {defaultMode: 'invalid-mode'}}),
			'utf-8',
		);
		process.chdir(testSubdir);
		process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');

		const {loadDefaultMode: fn} = await import('./index.js');
		t.is(fn(), undefined, 'Should return undefined for unrecognized mode value');
	} finally {
		process.chdir(originalCwd);
		if (originalEnv !== undefined) {
			process.env.PDM_CONFIG_DIR = originalEnv;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
});

const headlessTestDir = join(tmpdir(), `pdm-headless-test-${Date.now()}`);

test.before(() => {
	mkdirSync(headlessTestDir, {recursive: true});
});

test.after.always(() => {
	if (existsSync(headlessTestDir)) {
		rmSync(headlessTestDir, {recursive: true, force: true});
	}
});

async function withHeadlessConfig(
	subdir: string,
	configBody: unknown,
	envMaxTurns: string | undefined,
	assertion: (
		headless: {maxTurns?: number} | undefined,
		fallback: number,
	) => void,
): Promise<void> {
	const originalCwd = process.cwd();
	const originalConfigDir = process.env.PDM_CONFIG_DIR;
	const originalMaxTurns = process.env.PDM_MAX_TURNS;
	const testSubdir = join(headlessTestDir, subdir);
	mkdirSync(testSubdir, {recursive: true});

	try {
		writeFileSync(
			join(testSubdir, 'agents.config.json'),
			JSON.stringify(configBody),
			'utf-8',
		);
		process.chdir(testSubdir);
		process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');
		if (envMaxTurns !== undefined) {
			process.env.PDM_MAX_TURNS = envMaxTurns;
		} else {
			delete process.env.PDM_MAX_TURNS;
		}

		const {
			reloadAppConfig: reload,
			getAppConfig,
			DEFAULT_HEADLESS_MAX_TURNS,
		} = await import('./index.js');
		reload();
		assertion(getAppConfig().headless, DEFAULT_HEADLESS_MAX_TURNS);
	} finally {
		process.chdir(originalCwd);
		if (originalConfigDir !== undefined) {
			process.env.PDM_CONFIG_DIR = originalConfigDir;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
		if (originalMaxTurns !== undefined) {
			process.env.PDM_MAX_TURNS = originalMaxTurns;
		} else {
			delete process.env.PDM_MAX_TURNS;
		}
	}
}

test.serial('headless maxTurns defaults when not configured', async t => {
	await withHeadlessConfig(
		'headless-default',
		{pdm: {}},
		undefined,
		(headless, fallback) => {
			t.is(headless?.maxTurns, fallback);
		},
	);
});

test.serial('headless maxTurns loads from config', async t => {
	await withHeadlessConfig(
		'headless-config',
		{pdm: {headless: {maxTurns: 500}}},
		undefined,
		headless => {
			t.is(headless?.maxTurns, 500);
		},
	);
});

test.serial('headless maxTurns env var overrides config', async t => {
	await withHeadlessConfig(
		'headless-env-override',
		{pdm: {headless: {maxTurns: 500}}},
		'42',
		headless => {
			t.is(headless?.maxTurns, 42);
		},
	);
});

test.serial('headless maxTurns clamps config to at least 1', async t => {
	await withHeadlessConfig(
		'headless-clamp',
		{pdm: {headless: {maxTurns: 0}}},
		undefined,
		headless => {
			t.is(headless?.maxTurns, 1);
		},
	);
});

test.serial('headless maxTurns ignores invalid env var', async t => {
	await withHeadlessConfig(
		'headless-bad-env',
		{pdm: {headless: {maxTurns: 500}}},
		'not-a-number',
		headless => {
			t.is(headless?.maxTurns, 500);
		},
	);
});

test.serial('subagent limits have defaults and accept 0 and fractions', async t => {
	const originalCwd = process.cwd();
	const originalConfigDir = process.env.PDM_CONFIG_DIR;
	const folder = join(headlessTestDir, 'subagent-limits');
	mkdirSync(folder, {recursive: true});
	const {reloadAppConfig: reload, getSubagentLimits} = await import(
		'./index.js'
	);
	try {
		process.chdir(folder);
		process.env.PDM_CONFIG_DIR = join(folder, 'nonexistent-global');
		for (const [subagents, expected] of [
			[undefined, {maxTurns: 50, maxMinutes: 15}],
			[{maxTurns: 0}, {maxTurns: 0, maxMinutes: 15}],
			[{maxTurns: 7.6, maxMinutes: 2.5}, {maxTurns: 8, maxMinutes: 2.5}],
			[{maxTurns: -1, maxMinutes: 'long'}, {maxTurns: 0, maxMinutes: 15}],
		] as const) {
			writeFileSync(
				join(folder, 'agents.config.json'),
				JSON.stringify({pdm: {subagents}}),
			);
			reload();
			t.deepEqual(getSubagentLimits(), expected);
		}
	} finally {
		process.chdir(originalCwd);
		if (originalConfigDir === undefined) delete process.env.PDM_CONFIG_DIR;
		else process.env.PDM_CONFIG_DIR = originalConfigDir;
		reload();
	}
});

// Tests for agent-loop retry limits (pdm.retries)
async function withRetriesConfig(
	subdir: string,
	configBody: unknown,
	assertion: (retries: {
		maxRepeatedToolCalls: number;
		maxEmptyTurns: number;
		maxMalformedRetries: number;
	}) => void,
): Promise<void> {
	const originalCwd = process.cwd();
	const originalConfigDir = process.env.PDM_CONFIG_DIR;
	const testSubdir = join(headlessTestDir, subdir);
	mkdirSync(testSubdir, {recursive: true});

	try {
		writeFileSync(
			join(testSubdir, 'agents.config.json'),
			JSON.stringify(configBody),
			'utf-8',
		);
		process.chdir(testSubdir);
		process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');

		const {reloadAppConfig: reload, getAppConfig} = await import('./index.js');
		reload();
		const retries = getAppConfig().retries;
		if (!retries) {
			throw new Error('Resolved config should always carry retry limits');
		}
		assertion(retries);
	} finally {
		process.chdir(originalCwd);
		if (originalConfigDir !== undefined) {
			process.env.PDM_CONFIG_DIR = originalConfigDir;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
}

test.serial('retry limits default to the historical caps when not configured', async t => {
	await withRetriesConfig('retries-default', {pdm: {}}, retries => {
		t.is(retries.maxRepeatedToolCalls, 3);
		t.is(retries.maxEmptyTurns, 2);
		t.is(retries.maxMalformedRetries, 2);
	});
});

test.serial('retry limits load custom values from config', async t => {
	await withRetriesConfig(
		'retries-config',
		{
			pdm: {
				retries: {
					maxRepeatedToolCalls: 10,
					maxEmptyTurns: 5,
					maxMalformedRetries: 4,
				},
			},
		},
		retries => {
			t.is(retries.maxRepeatedToolCalls, 10);
			t.is(retries.maxEmptyTurns, 5);
			t.is(retries.maxMalformedRetries, 4);
		},
	);
});

test.serial('retry limits apply defaults for fields not configured', async t => {
	await withRetriesConfig(
		'retries-partial',
		{pdm: {retries: {maxRepeatedToolCalls: 7}}},
		retries => {
			t.is(retries.maxRepeatedToolCalls, 7);
			t.is(retries.maxEmptyTurns, 2);
			t.is(retries.maxMalformedRetries, 2);
		},
	);
});

test.serial('retry limits clamp maxRepeatedToolCalls to at least 2', async t => {
	await withRetriesConfig(
		'retries-clamp-repeated',
		{pdm: {retries: {maxRepeatedToolCalls: 1}}},
		retries => {
			// A fresh tool call already counts as 1 repeat, so anything below 2
			// would pause on every single tool call.
			t.is(retries.maxRepeatedToolCalls, 2);
		},
	);
});

test.serial('retry limits clamp negative values to their minimums', async t => {
	await withRetriesConfig(
		'retries-clamp-negative',
		{
			pdm: {
				retries: {
					maxRepeatedToolCalls: -5,
					maxEmptyTurns: -1,
					maxMalformedRetries: -1,
				},
			},
		},
		retries => {
			t.is(retries.maxRepeatedToolCalls, 2);
			t.is(retries.maxEmptyTurns, 0);
			t.is(retries.maxMalformedRetries, 0);
		},
	);
});

test.serial('retry limits ignore non-numeric values', async t => {
	await withRetriesConfig(
		'retries-invalid-types',
		{
			pdm: {
				retries: {
					maxRepeatedToolCalls: 'lots',
					maxEmptyTurns: null,
					maxMalformedRetries: {nope: true},
				},
			},
		},
		retries => {
			t.is(retries.maxRepeatedToolCalls, 3);
			t.is(retries.maxEmptyTurns, 2);
			t.is(retries.maxMalformedRetries, 2);
		},
	);
});

test.serial('getRetryLimits falls back per field, not per object', async t => {
	// A retries object missing a key would otherwise hand callers `undefined`,
	// and every `count >= limit` guard reading it evaluates false, silently
	// disabling the cap.
	const {
		getAppConfig,
		getRetryLimits,
		reloadAppConfig: reload,
	} = await import('./index.js');
	const config = getAppConfig();
	const original = config.retries;
	config.retries = {maxEmptyTurns: 5} as unknown as typeof original;
	try {
		const limits = getRetryLimits();
		t.is(limits.maxEmptyTurns, 5);
		t.is(limits.maxRepeatedToolCalls, 3);
		t.is(limits.maxMalformedRetries, 2);
	} finally {
		config.retries = original;
		reload();
	}
});

// Tests for modeProviders
async function withModeProvidersConfig(
	testName: string,
	configData: Record<string, unknown>,
	assertionFn: (modeProviders: unknown) => void,
) {
	const {tmpdir} = await import('os');
	const {join} = await import('path');
	const {mkdirSync, writeFileSync, rmSync} = await import('fs');
	
	const originalCwd = process.cwd();
	const originalConfigDir = process.env.PDM_CONFIG_DIR;
	const testDir = join(tmpdir(), `pdm-modeproviders-test-${Date.now()}-${testName}`);
	mkdirSync(testDir, {recursive: true});

	try {
		// Define some valid providers to test against
		const providers = [
			{
				name: 'TestProvider1',
				models: ['model1', 'model2'],
			},
			{
				name: 'TestProvider2',
				models: [],
			}
		];
		
		const fullConfig = {
			...configData,
			pdm: {
				...(configData.pdm as Record<string, unknown> || {}),
				providers,
			}
		};

		writeFileSync(
			join(testDir, 'agents.config.json'),
			JSON.stringify(fullConfig),
			'utf-8',
		);
		process.chdir(testDir);
		process.env.PDM_CONFIG_DIR = testDir;

		const {
			reloadAppConfig: reload,
			getAppConfig,
		} = await import('./index.js');
		
		reload();
		assertionFn(getAppConfig().modeProviders);
	} finally {
		process.chdir(originalCwd);
		if (originalConfigDir !== undefined) {
			process.env.PDM_CONFIG_DIR = originalConfigDir;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
		rmSync(testDir, {recursive: true, force: true});
	}
}

test.serial('modeProviders loads valid config', async t => {
	await withModeProvidersConfig(
		'valid',
		{
			pdm: {
				modeProviders: {
					plan: {
						provider: 'TestProvider1',
						model: 'model1'
					}
				}
			}
		},
		modeProviders => {
			t.deepEqual(modeProviders, {
				plan: {
					provider: 'TestProvider1',
					model: 'model1'
				}
			});
		}
	);
});

test.serial('modeProviders ignores missing provider or model string', async t => {
	await withModeProvidersConfig(
		'missing-fields',
		{
			pdm: {
				modeProviders: {
					plan: {
						provider: 'TestProvider1'
					},
					yolo: {
						model: 'model1'
					}
				}
			}
		},
		modeProviders => {
			t.is(modeProviders, undefined);
		}
	);
});

test.serial('modeProviders ignores unknown provider', async t => {
	await withModeProvidersConfig(
		'unknown-provider',
		{
			pdm: {
				modeProviders: {
					plan: {
						provider: 'UnknownProvider',
						model: 'model1'
					}
				}
			}
		},
		modeProviders => {
			t.is(modeProviders, undefined);
		}
	);
});

test.serial('modeProviders ignores unknown model for provider', async t => {
	await withModeProvidersConfig(
		'unknown-model',
		{
			pdm: {
				modeProviders: {
					plan: {
						provider: 'TestProvider1',
						model: 'unknown-model'
					}
				}
			}
		},
		modeProviders => {
			t.is(modeProviders, undefined);
		}
	);
});

test.serial('modeProviders accepts model if provider has empty models list', async t => {
	await withModeProvidersConfig(
		'empty-models-list',
		{
			pdm: {
				modeProviders: {
					plan: {
						provider: 'TestProvider2',
						model: 'any-model'
					}
				}
			}
		},
		modeProviders => {
			t.deepEqual(modeProviders, {
				plan: {
					provider: 'TestProvider2',
					model: 'any-model'
				}
			});
		}
	);
});

// Tests for tune (pdm.tune)
const tuneTestDir = join(tmpdir(), `pdm-tune-test-${Date.now()}`);

test.before(() => {
	mkdirSync(tuneTestDir, {recursive: true});
});

test.after.always(() => {
	if (existsSync(tuneTestDir)) {
		rmSync(tuneTestDir, {recursive: true, force: true});
	}
});

async function withTuneConfig(
	subdir: string,
	configBody: unknown,
	assertion: (appConfig: AppConfig) => void,
): Promise<void> {
	const originalCwd = process.cwd();
	const originalConfigDir = process.env.PDM_CONFIG_DIR;
	const testSubdir = join(tuneTestDir, subdir);
	mkdirSync(testSubdir, {recursive: true});

	try {
		writeFileSync(
			join(testSubdir, 'agents.config.json'),
			JSON.stringify(configBody),
			'utf-8',
		);
		process.chdir(testSubdir);
		process.env.PDM_CONFIG_DIR = join(testSubdir, 'nonexistent-global');

		const {reloadAppConfig: reload, getAppConfig} = await import('./index.js');
		reload();
		assertion(getAppConfig());
	} finally {
		clearAppConfig();
		process.chdir(originalCwd);
		if (originalConfigDir !== undefined) {
			process.env.PDM_CONFIG_DIR = originalConfigDir;
		} else {
			delete process.env.PDM_CONFIG_DIR;
		}
	}
}

test.serial(
	'loadAppConfig reads pdm.tune.includeAgentsMd from agents.config.json',
	async t => {
		await withTuneConfig(
			'tune-include-agents-md',
			{pdm: {tune: {includeAgentsMd: false}}},
			appConfig => {
				t.is(appConfig.tune?.includeAgentsMd, false);
			},
		);
	},
);

test.serial(
	'resolveTune applies project tune end-to-end through getAppConfig()',
	async t => {
		await withTuneConfig(
			'tune-resolve-e2e',
			{pdm: {tune: {includeAgentsMd: false}}},
			appConfig => {
				const resolved = resolveTune(appConfig, undefined, {});
				// agents.config.json tune flows through and is not overridden by empty preferences
				t.is(resolved.includeAgentsMd, false);
			},
		);
	},
);

test.serial(
	'loadAppConfig returns no tune when agents.config.json omits it',
	async t => {
		await withTuneConfig(
			'tune-absent',
			{pdm: {}},
			appConfig => {
				t.is(appConfig.tune, undefined);
			},
		);
	},
);
