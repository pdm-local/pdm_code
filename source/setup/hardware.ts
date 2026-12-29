/**
 * What this computer can run: its graphics memory, or the shared memory of
 * machines whose processor and graphics chip use the same RAM.
 */

import {execFile} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {totalmem} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
const GIB = 1024 ** 3;
const NVIDIA_TIMEOUT_MS = 5000;
/** Below this, a graphics chip only drives the screen. */
const SMALLEST_USEFUL_GIB = 3;

export interface Hardware {
	/**
	 * `gpu`: a card with its own memory. `shared`: one memory for everything
	 * (Apple silicon, NVIDIA GB10). `cpu`: no graphics chip we could read.
	 */
	kind: 'gpu' | 'shared' | 'cpu';
	name: string;
	/** Memory of all cards together, or the RAM for the other two kinds. */
	memoryGiB: number;
}

export interface HardwareSources {
	platform: NodeJS.Platform;
	arch: string;
	ramGiB: number;
	/** Output of nvidia-smi as `name, MiB` lines, or null when it can't run. */
	nvidia: () => Promise<string | null>;
	/** Bytes of memory per AMD card, from the Linux driver. */
	amd: () => number[];
}

async function readNvidia(): Promise<string | null> {
	try {
		const {stdout} = await execFileAsync(
			'nvidia-smi',
			['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
			{timeout: NVIDIA_TIMEOUT_MS},
		);
		return stdout;
	} catch {
		return null;
	}
}

function readAmd(): number[] {
	const root = '/sys/class/drm';
	try {
		return readdirSync(root)
			.filter(entry => /^card\d+$/.test(entry))
			.flatMap(card => {
				try {
					const file = join(root, card, 'device', 'mem_info_vram_total');
					return [Number(readFileSync(file, 'utf8'))];
				} catch {
					return [];
				}
			});
	} catch {
		return [];
	}
}

function defaultSources(): HardwareSources {
	return {
		platform: process.platform,
		arch: process.arch,
		ramGiB: totalmem() / GIB,
		nvidia: readNvidia,
		amd: readAmd,
	};
}

export async function detectHardware(
	sources: HardwareSources = defaultSources(),
): Promise<Hardware> {
	const {ramGiB} = sources;
	if (sources.platform === 'darwin' && sources.arch === 'arm64') {
		return {kind: 'shared', name: 'Apple silicon', memoryGiB: ramGiB};
	}

	const cards = ((await sources.nvidia()) ?? '')
		.split('\n')
		.map(line => /^(.+),\s*([^,]+)$/.exec(line.trim()))
		.filter(match => match !== null)
		.map(match => ({name: match[1], gib: Number(match[2]) / 1024}));
	if (cards.length > 0) {
		const name = cards.map(card => card.name).join(' + ');
		// Chips that share the RAM report "[N/A]" as their own memory.
		return cards.some(card => Number.isNaN(card.gib))
			? {kind: 'shared', name, memoryGiB: ramGiB}
			: {kind: 'gpu', name, memoryGiB: cards.reduce((a, c) => a + c.gib, 0)};
	}

	const amd = sources
		.amd()
		.map(bytes => bytes / GIB)
		.filter(gib => gib >= SMALLEST_USEFUL_GIB);
	if (amd.length > 0) {
		const memoryGiB = amd.reduce((a, b) => a + b, 0);
		return {kind: 'gpu', name: 'AMD graphics card', memoryGiB};
	}
	return {kind: 'cpu', name: 'no graphics card found', memoryGiB: ramGiB};
}

/**
 * Whether a model file of this size runs here with room for a long context.
 *
 * One GiB of a card stays free for the screen; machines with one shared memory
 * give the model 70% of it. The context part is an estimate on the safe side,
 * not a measurement: a fifth of the model, and never under 2 GiB.
 */
export function fitsInMemory(sizeBytes: number, hardware: Hardware): boolean {
	const {kind, memoryGiB} = hardware;
	const budget =
		kind === 'gpu'
			? memoryGiB - 1
			: memoryGiB * (kind === 'shared' ? 0.7 : 0.5);
	const files = sizeBytes / GIB;
	return files + Math.max(2, files * 0.2) <= budget;
}
