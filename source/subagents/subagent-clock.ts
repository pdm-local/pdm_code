// setTimeout fires at once when it is given more than this (about 25 days).
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Stops a subagent that ran for too long. The time a user takes to approve a
 * tool is not counted, so the clock can be paused.
 */
export class SubagentClock {
	/** Aborts when the time is over or when the parent run is cancelled. */
	readonly signal: AbortSignal;
	private readonly timeout = new AbortController();
	private remainingMs: number;
	private startedAt = 0;
	private timer: NodeJS.Timeout | undefined;

	/** @param limitMs - Time allowed, or 0 for no limit */
	constructor(
		private readonly limitMs: number,
		private readonly parentSignal?: AbortSignal,
	) {
		this.remainingMs = limitMs;
		this.signal = parentSignal
			? AbortSignal.any([parentSignal, this.timeout.signal])
			: this.timeout.signal;
		this.resume();
	}

	/** Whether the time limit, not the user, ended the run. */
	get isOver(): boolean {
		return this.timeout.signal.aborted && !this.parentSignal?.aborted;
	}

	pause(): void {
		if (!this.timer) return;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.remainingMs -= Date.now() - this.startedAt;
	}

	resume(): void {
		if (this.limitMs <= 0 || this.timer) return;
		this.startedAt = Date.now();
		this.timer = setTimeout(
			() => this.timeout.abort(),
			Math.min(Math.max(0, this.remainingMs), MAX_TIMER_MS),
		);
	}
}
