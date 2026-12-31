import test from 'ava';
import {findRepeatedPassage, RepetitionGuard} from './repetition-guard.js';

const passage =
	'So the window is valid. Let me check the stock again: held goes down, the shelf goes down, and nothing else changes. Hmm, wait. ';
const varied = (lines: number) =>
	Array.from(
		{length: lines},
		(_, i) => `Step ${i}: file ${i * 7} has ${i * i} rows.\n`,
	).join('');

test('finds a passage repeated to the end', t => {
	const found = findRepeatedPassage(varied(50) + passage.repeat(30));
	t.is(found?.length, passage.length);
	t.true(passage.repeat(2).includes(found ?? 'none'));
});

test('finds a long passage and a single repeated character', t => {
	const long = varied(60);
	t.is(findRepeatedPassage(long.repeat(5))?.length, long.length);
	t.is(findRepeatedPassage('\n'.repeat(3000))?.length, 1);
});

test('leaves text alone that repeats too little, or only its pattern', t => {
	t.is(findRepeatedPassage(varied(400)), null);
	t.is(findRepeatedPassage(varied(60).repeat(4)), null);
	t.is(findRepeatedPassage(varied(100) + passage.repeat(5)), null);
	t.is(findRepeatedPassage(passage.repeat(40) + varied(5)), null);
	t.is(findRepeatedPassage(''), null);
});

test('the guard finds a loop in small pieces, soon after it starts', t => {
	const guard = new RepetitionGuard();
	const text = varied(200) + passage.repeat(100);
	let seen = 0;
	let found: string | null = null;
	while (!found && seen < text.length) {
		found = guard.add(text.slice(seen, seen + 7));
		seen += 7;
	}
	t.is(found?.length, passage.length);
	t.true(seen < varied(200).length + 4000);
});
