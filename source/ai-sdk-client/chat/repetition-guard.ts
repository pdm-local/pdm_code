// A passage counts as a loop when it comes back word for word often enough to
// rule out a model that will still recover: 5 times, or 3 times for a long
// one. One recorded run wrote 10,693 characters twice and then solved its
// task, another wrote 21,865 characters until the time limit.
const MIN_REPEATS = 5;
const MIN_REPEATS_LONG = 3;
const LONG_LOOP_CHARS = 20_000;
const MIN_LOOP_CHARS = 3000;
const MAX_PASSAGE_CHARS = 30_000;
const KEPT_CHARS = MAX_PASSAGE_CHARS * MIN_REPEATS_LONG;
const CHECK_EVERY_CHARS = 500;
const PROBE_CHARS = 64;

/** The passage `text` ends in over and over, or null when it does not. */
export function findRepeatedPassage(text: string): string | null {
	if (text.length < MIN_LOOP_CHARS) return null;

	const probeStart = text.length - PROBE_CHARS;
	const probe = text.slice(probeStart);
	let at = text.lastIndexOf(probe, probeStart - 1);
	while (at !== -1) {
		const period = probeStart - at;
		if (period > MAX_PASSAGE_CHARS) return null;
		const needed = Math.max(
			MIN_LOOP_CHARS,
			Math.min(
				period * MIN_REPEATS,
				Math.max(period * MIN_REPEATS_LONG, LONG_LOOP_CHARS),
			),
		);
		if (needed <= text.length) {
			const start = text.length - needed;
			if (text.slice(start + period) === text.slice(start, -period)) {
				return text.slice(-period);
			}
		}
		if (at === 0) return null;
		at = text.lastIndexOf(probe, at - 1);
	}
	return null;
}

/** Watches one streamed part (thinking or answer) for a model stuck in a loop. */
export class RepetitionGuard {
	private tail = '';
	private unchecked = 0;

	/** Adds streamed text and returns the repeated passage once there is one. */
	add(text: string): string | null {
		this.tail += text;
		this.unchecked += text.length;
		if (this.unchecked < CHECK_EVERY_CHARS) return null;
		this.unchecked = 0;
		this.tail = this.tail.slice(-KEPT_CHARS);
		return findRepeatedPassage(this.tail);
	}
}
