import {spawnSync} from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test from 'ava';

console.log('\nsandbox.spec.ts');

const LAUNCHER = resolve('scripts/pdm-sandbox');
const base = mkdtempSync(join(tmpdir(), 'pdm-sandbox-spec-'));
const project = join(base, 'project');
const outside = join(base, 'outside');
mkdirSync(join(project, '.git', 'hooks'), {recursive: true});
mkdirSync(outside);
writeFileSync(join(outside, 'private.txt'), 'private');

function locked(command: string[], options: string[] = []) {
	return spawnSync(LAUNCHER, [project, ...options, '--', ...command], {
		encoding: 'utf8',
		env: {
			...process.env,
			PDM_SANDBOX_DIR: join(base, 'state'),
			SECRET_FOR_TEST: 'made-up',
		},
	});
}

const python = (code: string) => ['python3', '-c', code];

// The launcher needs Linux 6.12 or newer and Python 3; elsewhere it refuses to start.
const works = process.platform === 'linux' && locked(['true']).status === 0;
const lockedTest = works ? test : test.skip;

test.after.always(() => {
	rmSync(base, {recursive: true, force: true});
});

lockedTest('the project can be written, other folders cannot be opened', t => {
	t.is(locked(['sh', '-c', 'echo made > new.txt']).status, 0);
	t.is(readFileSync(join(project, 'new.txt'), 'utf8'), 'made\n');
	t.not(locked(['cat', join(outside, 'private.txt')]).status, 0);
	t.not(locked(['sh', '-c', `echo x > ${outside}/new.txt`]).status, 0);
	t.false(existsSync(join(outside, 'new.txt')));
});

lockedTest('a link inside the project does not lead out of it', t => {
	const command = `ln -s ${outside}/private.txt link && cat link`;
	t.not(locked(['sh', '-c', command]).status, 0);
});

lockedTest('only the ports that were named can be reached', t => {
	// Nothing listens on these ports: "refused by the kernel" (13, EACCES) and
	// "nobody answered" (111, ECONNREFUSED) tell the two cases apart.
	const connect = (port: number) =>
		python(
			`import socket,sys; sys.exit(socket.socket().connect_ex(("127.0.0.1",${port})))`,
		);
	const options = ['--server', 'http://127.0.0.1:9/v1', '--port', '11'];
	t.is(locked(connect(9), options).status, 111);
	t.is(locked(connect(11), options).status, 111);
	t.is(locked(connect(13), options).status, 13);
});

lockedTest('other kinds of socket are refused', t => {
	for (const [name, arguments_] of [
		['UDP', 'socket.AF_INET, socket.SOCK_DGRAM'],
		['multipath TCP', 'socket.AF_INET, socket.SOCK_STREAM, 262'],
		['Unix', 'socket.AF_UNIX, socket.SOCK_STREAM'],
	]) {
		const run = locked(python(`import socket; socket.socket(${arguments_})`));
		t.is(run.status, 1, name);
		t.regex(run.stderr, /PermissionError|not supported/, name);
	}
});

lockedTest('variables from the shell are not passed on', t => {
	const run = locked(['env']);
	t.is(run.status, 0);
	t.notRegex(run.stdout, /SECRET_FOR_TEST/);
	t.regex(run.stdout, /PDM_OFFLINE=1/);
});

lockedTest('a changed git hook is reported and the exit code is kept', t => {
	const quiet = locked(['sh', '-c', 'exit 7']);
	t.is(quiet.status, 7);
	t.notRegex(quiet.stderr, /WARNING/);
	const run = locked(['sh', '-c', 'echo true > .git/hooks/post-commit']);
	t.is(run.status, 0);
	t.regex(run.stderr, /WARNING.*hooks changed/);
});

lockedTest('a folder that contains the private home is refused', t => {
	const run = spawnSync(LAUNCHER, [base, '--', 'true'], {
		encoding: 'utf8',
		env: {...process.env, PDM_SANDBOX_DIR: join(base, 'state')},
	});
	t.is(run.status, 1);
	t.regex(run.stderr, /choose one project folder/);
});
