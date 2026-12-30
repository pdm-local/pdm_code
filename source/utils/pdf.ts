/**
 * Text and page images of PDF files.
 *
 * `pdf-parse` (with pdf.js and its canvas) is loaded only when a PDF is
 * opened, so nobody else pays for it at startup.
 */

import {readFile, stat} from 'node:fs/promises';
import {basename} from 'node:path';
import {
	MAX_PDF_BYTES,
	MAX_PDF_PAGE_IMAGES,
	PDF_PAGE_IMAGE_WIDTH,
	PDF_SPARSE_PAGE_CHARS,
} from '@/constants';
import type {ImageAttachment} from '@/types/core';

/** Whether a path names a PDF. */
export function isPdfPath(path: string): boolean {
	return path.toLowerCase().endsWith('.pdf');
}

/** Refuse a PDF too large to hold in memory and parse. */
export function assertPdfSize(bytes: number): void {
	if (bytes > MAX_PDF_BYTES) {
		throw new Error(
			`PDF is ${Math.round(bytes / 1024 ** 2)} MB, the limit is ${MAX_PDF_BYTES / 1024 ** 2} MB`,
		);
	}
}

async function openPdf(data: Uint8Array) {
	const {PDFParse} = await import('pdf-parse');
	// A PDF can carry PostScript functions; never compile them with eval.
	// The copy matters: pdf.js takes the buffer over and empties it.
	return new PDFParse({data: new Uint8Array(data), isEvalSupported: false});
}

/** Text of every page, in order. A scanned page gives an empty string. */
export async function readPdfPages(data: Uint8Array): Promise<string[]> {
	const parser = await openPdf(data);
	try {
		const {pages} = await parser.getText({pageJoiner: ''});
		return pages.map(page => page.text.trim());
	} finally {
		await parser.destroy();
	}
}

/**
 * Parse a page selection such as "3", "3-7" or "1,4-6" against a document of
 * `total` pages. Pages past the end are dropped; an error is thrown when
 * nothing is left or the text is not a selection.
 */
export function parsePageSelection(selection: string, total: number): number[] {
	const pages = new Set<number>();
	for (const part of selection.split(',')) {
		const match = /^\s*(\d{1,6})\s*(?:-\s*(\d{1,6})\s*)?$/.exec(part);
		const first = Number(match?.[1]);
		const last = Number(match?.[2] ?? match?.[1]);
		if (!match || first < 1 || last < first) {
			throw new Error(
				`Invalid pages "${selection}". Use a form like "3", "3-7" or "1,4-6".`,
			);
		}
		for (let page = first; page <= Math.min(last, total); page++) {
			pages.add(page);
		}
	}
	if (pages.size === 0) {
		throw new Error(
			`Pages "${selection}" do not exist: the document has ${total}.`,
		);
	}
	return [...pages].sort((a, b) => a - b);
}

/** Write page numbers the way `parsePageSelection` reads them: "1-3,7". */
export function formatPageSelection(pages: number[]): string {
	const ranges: Array<[number, number]> = [];
	for (const page of pages) {
		const current = ranges.at(-1);
		if (current && page === current[1] + 1) current[1] = page;
		else ranges.push([page, page]);
	}
	return ranges
		.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`))
		.join(',');
}

/** Pages with so little text that what they show must be an image. */
function sparsePages(pages: string[]): number[] {
	return pages.flatMap((text, index) =>
		text.replace(/\s/g, '').length < PDF_SPARSE_PAGE_CHARS ? [index + 1] : [],
	);
}

/** Page texts as one document, each under a `[Page N of M]` line. */
export function joinPdfPages(pages: string[], numbers?: number[]): string {
	return (numbers ?? pages.map((_, index) => index + 1))
		.map(page => `[Page ${page} of ${pages.length}]\n${pages[page - 1]}`)
		.join('\n\n');
}

/** Advice for pages whose text is missing, or '' when there are none. */
export function sparsePageNote(pages: string[], numbers?: number[]): string {
	const sparse = sparsePages(pages).filter(
		page => !numbers || numbers.includes(page),
	);
	return sparse.length > 0
		? `[Almost no text on page ${formatPageSelection(sparse)}: probably scans or drawings. Use analyze_image with pages to see them, at most ${MAX_PDF_PAGE_IMAGES} at a time.]`
		: '';
}

/** Render pages of a PDF file to PNG images. */
export async function renderPdfPages(
	path: string,
	selection: string,
): Promise<{images: ImageAttachment[]; pages: number[]; total: number}> {
	assertPdfSize((await stat(path)).size);
	const parser = await openPdf(await readFile(path));
	try {
		const {total} = await parser.getInfo();
		const pages = parsePageSelection(selection, total);
		if (pages.length > MAX_PDF_PAGE_IMAGES) {
			throw new Error(
				`${pages.length} pages asked for, at most ${MAX_PDF_PAGE_IMAGES} can be viewed at a time.`,
			);
		}
		const shots = await parser.getScreenshot({
			partial: pages,
			desiredWidth: PDF_PAGE_IMAGE_WIDTH,
			imageDataUrl: false,
		});
		return {
			images: shots.pages.map(shot => ({
				data: Buffer.from(shot.data).toString('base64'),
				mediaType: 'image/png',
				source: `${basename(path)} page ${shot.pageNumber}`,
			})),
			pages,
			total,
		};
	} finally {
		await parser.destroy();
	}
}
