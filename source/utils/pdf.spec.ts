import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'ava';
import {makePdf} from '@/test-utils/make-pdf';
import {loadFileContent} from './file-content-loader';
import {
	assertPdfSize,
	formatPageSelection,
	joinPdfPages,
	parsePageSelection,
	readPdfPages,
	renderPdfPages,
	sparsePageNote,
} from './pdf';

const LONG = 'This page has enough words on it to count.';

const dir = mkdtempSync(join(tmpdir(), 'pdm-pdf-'));
test.after.always(() => rmSync(dir, {recursive: true, force: true}));

test('readPdfPages keeps the pages apart and reports an empty one', async t => {
	const pages = await readPdfPages(makePdf([LONG, null, 'Third page text.']));
	t.deepEqual(pages, [LONG, '', 'Third page text.']);
});

test('joinPdfPages marks each page, and the note names pages without text', t => {
	const pages = [LONG, '', LONG];
	t.is(joinPdfPages(pages, [2, 3]), `[Page 2 of 3]\n\n\n[Page 3 of 3]\n${LONG}`);
	t.regex(sparsePageNote(pages), /page 2: probably scans/);
	t.is(sparsePageNote(pages, [1, 3]), '');
});

for (const [selection, expected] of [
	['3', [3]],
	['2-4', [2, 3, 4]],
	['5,1-2', [1, 2, 5]],
	['4-99', [4, 5]],
	[' 1 , 3 - 4 ', [1, 3, 4]],
] as const) {
	test(`parsePageSelection reads "${selection}"`, t => {
		t.deepEqual(parsePageSelection(selection, 5), [...expected]);
	});
}

for (const selection of ['', '0', '4-2', 'all', '6', '1;2', '1-']) {
	test(`parsePageSelection refuses "${selection}"`, t => {
		t.throws(() => parsePageSelection(selection, 5));
	});
}

test('formatPageSelection writes ranges', t => {
	t.is(formatPageSelection([1, 2, 3, 7, 9, 10]), '1-3,7,9-10');
});

test('renderPdfPages returns PNG images of the asked pages only', async t => {
	const path = join(dir, 'render.pdf');
	writeFileSync(path, makePdf([LONG, null, LONG]));
	const {images, pages, total} = await renderPdfPages(path, '2-3');
	t.is(total, 3);
	t.deepEqual(pages, [2, 3]);
	t.is(images.length, 2);
	t.is(images[0].source, 'render.pdf page 2');
	const png = Buffer.from(images[0].data, 'base64');
	t.is(png.subarray(1, 4).toString(), 'PNG');
	t.is(png.readUInt32BE(16), 1200);
});

test('renderPdfPages refuses more than five pages', async t => {
	const path = join(dir, 'many.pdf');
	writeFileSync(path, makePdf(Array(7).fill(LONG)));
	await t.throwsAsync(() => renderPdfPages(path, '1-6'), {
		message: /at most 5/,
	});
});

test('a PDF over the size limit is refused', t => {
	t.throws(() => assertPdfSize(51 * 1024 * 1024), {message: /limit is 50 MB/});
	t.notThrows(() => assertPdfSize(50 * 1024 * 1024));
});

test('an @mention of a PDF brings in its text', async t => {
	const path = join(dir, 'mention.pdf');
	writeFileSync(path, makePdf([LONG, null]));
	const {success, content} = await loadFileContent(path);
	t.true(success);
	t.regex(content ?? '', /\[Page 1 of 2\]\nThis page has enough/);
	t.regex(content ?? '', /Almost no text on page 2/);
});

test('an @mention of an image names the tool that can see it', async t => {
	const path = join(dir, 'shot.png');
	writeFileSync(path, 'x');
	t.regex((await loadFileContent(path)).content ?? '', /analyze_image/);
});
