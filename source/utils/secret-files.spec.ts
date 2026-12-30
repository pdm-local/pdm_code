import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import {resolveToolApproval} from '@/tools/approval-policy';
import {readFileTool} from '@/tools/read-file';
import {searchDocumentTool} from '@/tools/search-document';
import type {DevelopmentMode} from '@/types/core';
import {searchProjectContents} from './file-search';
import {isSecretFile, isSecretPath} from './secret-files';

const dir = mkdtempSync(join(tmpdir(), 'pdm-secret-'));
writeFileSync(join(dir, '.env'), 'TOKEN=made-up-value');
writeFileSync(join(dir, '.env.example'), 'TOKEN=made-up-placeholder');
writeFileSync(join(dir, 'app.ts'), 'const TOKEN = read();');
symlinkSync(join(dir, '.env'), join(dir, 'notes.txt'));
mkdirSync(join(dir, '.ssh'));
writeFileSync(join(dir, '.ssh', 'config'), 'TOKEN');
test.after.always(() => rmSync(dir, {recursive: true, force: true}));

for (const path of [
	'.env',
	'app/.env.local',
	'.ENV',
	'config\\.env',
	'credentials.json',
	'home/.ssh/config',
	'deploy.pem',
	'id_ed25519',
	'.npmrc',
	'auth.json',
]) {
	test(`${path} counts as secret`, t => t.true(isSecretPath(path)));
}

for (const path of [
	'.env.example',
	'src/environment.ts',
	'auth.ts',
	'id_ed25519.pub',
	'keyboard.ts',
	'docs/credentials.md',
]) {
	test(`${path} does not count as secret`, t => t.false(isSecretPath(path)));
}

test('a link to a secret file counts as secret', t => {
	t.true(isSecretFile(join(dir, 'notes.txt')));
	t.false(isSecretFile(join(dir, 'app.ts')));
});

for (const [mode, asks] of [
	['normal', true],
	['auto-accept', true],
	['headless', true],
	['plan', true],
	['yolo', false],
] as Array<[DevelopmentMode, boolean]>) {
	test(`reading a secret file in ${mode} mode asks: ${asks}`, async t => {
		for (const entry of [readFileTool, searchDocumentTool]) {
			const ask = (args: object) =>
				resolveToolApproval(entry.name, entry, args, {mode});
			t.is(await ask({path: join(dir, '.env'), query: 'x'}), asks);
			t.false(await ask({path: join(dir, 'app.ts'), query: 'x'}));
		}
	});
}

test('content search leaves secret files out and names them', async t => {
	const result = await searchProjectContents('TOKEN', dir, 30, true);
	t.deepEqual(result.matches.map(match => match.file).sort(), [
		'.env.example',
		'app.ts',
	]);
	t.true(result.secretFiles.includes('.env'));
});
