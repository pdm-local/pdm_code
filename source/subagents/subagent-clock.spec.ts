import test from 'ava';
import {SubagentClock} from './subagent-clock.js';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('a limit longer than a timer can hold does not end at once', async t => {
	const clock = new SubagentClock(100_000 * 60_000);
	await wait(30);
	t.false(clock.isOver);
	clock.pause();
});

test('a cancelled parent run is not reported as out of time', t => {
	const parent = new AbortController();
	const clock = new SubagentClock(60_000, parent.signal);
	parent.abort();
	t.true(clock.signal.aborted);
	t.false(clock.isOver);
	clock.pause();
});
