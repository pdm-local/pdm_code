/**
 * Build a small PDF for tests. Each entry is one page: a string is its text,
 * null makes a page that only holds a drawn box, like a scan without text.
 */
export function makePdf(pages: Array<string | null>): Buffer {
	const objects: string[] = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	];
	pages.forEach((text, i) => {
		const stream =
			text === null
				? '20 20 100 60 re S'
				: `BT /F1 12 Tf 20 150 Td (${text.replace(/[\\()]/g, '\\$&')}) Tj ET`;
		// Wide enough for the text: pdf.js leaves out what is off the page.
		const width = Math.max(200, 40 + (text?.length ?? 0) * 12);
		objects.push(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
			`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		);
	});

	let body = '%PDF-1.4\n';
	const offsets = objects.map((object, i) => {
		const offset = body.length;
		body += `${i + 1} 0 obj\n${object}\nendobj\n`;
		return offset;
	});
	const xref = offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`);
	return Buffer.from(
		`${body}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
		'latin1',
	);
}
