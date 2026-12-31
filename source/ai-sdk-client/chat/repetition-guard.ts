// A passage counts as a loop when it comes back word for word at least this
// often and fills at least this many characters. In 73 recorded runs this
// matched every run that was stuck and none of the others.
const MIN_REPEATS = 5;
const MIN_LOOP_CHARS = 3000;
const MAX_PASSAGE_CHARS = 4000;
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
		const needed = Math.max(MIN_LOOP_CHARS, period * MIN_REPEATS);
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
		this.tail = this.tail.slice(-MAX_PASSAGE_CHARS * MIN_REPEATS);
		return findRepeatedPassage(this.tail);
	}
}
