import test from 'ava';
import {
	detectHardware,
	fitsInMemory,
	type Hardware,
	type HardwareSources,
} from './hardware';

console.log('\nhardware.spec.ts');

const sources = (changes: Partial<HardwareSources>): HardwareSources => ({
	platform: 'linux',
	arch: 'x64',
	ramGiB: 32,
	nvidia: async () => null,
	amd: () => [],
	...changes,
});

test('reads one card, several cards, and shared memory', async t => {
	const one = await detectHardware(
		sources({nvidia: async () => 'NVIDIA GeForce RTX 4060 Ti, 16380\n'}),
	);
	t.is(one.kind, 'gpu');
	t.is(Math.round(one.memoryGiB), 16);
	const two = await detectHardware(
		sources({nvidia: async () => 'Card A, 24576\nCard B, 24576\n'}),
	);
	t.is(two.memoryGiB, 48);
	const shared = await detectHardware(
		sources({ramGiB: 121, nvidia: async () => 'NVIDIA GB10, [N/A]\n'}),
	);
	t.deepEqual([shared.kind, shared.memoryGiB], ['shared', 121]);
	const mac = await detectHardware(
		sources({platform: 'darwin', arch: 'arm64', ramGiB: 16}),
	);
	t.is(mac.kind, 'shared');
});

test('reads AMD cards and ignores a chip that only drives the screen', async t => {
	const amd = await detectHardware(sources({amd: () => [16 * 1024 ** 3]}));
	t.deepEqual([amd.kind, amd.memoryGiB], ['gpu', 16]);
	const small = await detectHardware(sources({amd: () => [512 * 1024 ** 2]}));
	t.is(small.kind, 'cpu');
});

test('a model fits only with room for its context', t => {
	const card = (memoryGiB: number): Hardware => ({
		kind: 'gpu',
		name: 'Test card',
		memoryGiB,
	});
	t.true(fitsInMemory(7.6e9, card(16)));
	t.false(fitsInMemory(7.6e9, card(8)));
	t.false(fitsInMemory(14e9, card(16)));
	t.true(fitsInMemory(37e9, {...card(121), kind: 'shared'}));
});
