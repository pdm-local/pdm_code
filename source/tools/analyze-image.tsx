import {resolve} from 'node:path';
import {Box, Text} from 'ink';
import React from 'react';
import {MAX_PDF_PAGE_IMAGES} from '@/constants';
import {useTheme} from '@/hooks/useTheme';
import {getProjectRoot, getSafeSessionCwd} from '@/services/session-cwd';
import type {
	ImageAttachment,
	PdmCodeToolExport,
	ToolExecutionContext,
} from '@/types/core';
import {jsonSchema, tool} from '@/types/core';
import {
	MAX_IMAGE_BYTES,
	mediaTypeForPath,
	readImageFile,
} from '@/utils/clipboard-image';
import {formatError} from '@/utils/error-formatter';
import {isValidFilePath, resolveFilePath} from '@/utils/path-validation';
import {formatPageSelection, isPdfPath, renderPdfPages} from '@/utils/pdf';
import {
	DEFAULT_QUESTION,
	describeImages,
	VisionUnavailableError,
} from '@/vision/vision-delegate';

interface AnalyzeImageArgs {
	path: string;
	question?: string;
	pages?: string;
}

/** The image itself, or the asked pages of a PDF as images. */
async function loadImages(
	args: AnalyzeImageArgs,
): Promise<{images: ImageAttachment[]; note: string}> {
	const absPath = resolve(getSafeSessionCwd(), args.path);
	if (isPdfPath(absPath)) {
		const {images, pages, total} = await renderPdfPages(
			absPath,
			args.pages ?? '1',
		);
		return {
			images,
			note: `Page ${formatPageSelection(pages)} of ${total} of the PDF "${args.path}", in this order.`,
		};
	}
	const image = readImageFile(absPath);
	if (!image) {
		throw new Error(
			`Could not read image "${args.path}". It may not exist, may not be a supported image type, or may exceed the ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB size limit.`,
		);
	}
	return {images: [image], note: ''};
}

const executeAnalyzeImage = async (
	args: AnalyzeImageArgs,
	context?: ToolExecutionContext,
): Promise<string> => {
	let loaded: Awaited<ReturnType<typeof loadImages>>;
	try {
		loaded = await loadImages(args);
	} catch (error) {
		return formatError(error);
	}

	const {images, note} = loaded;
	const providerConfig = context?.client?.getProviderConfig();
	const question = [note, args.question ?? (note && DEFAULT_QUESTION)]
		.filter(Boolean)
		.join('\n');
	try {
		const result = await describeImages(
			{
				images,
				question: question || undefined,
				currentProvider: providerConfig?.name,
				currentModel: context?.client?.getCurrentModel(),
				providerConfig,
			},
			{signal: context?.abortSignal},
		);
		return `[analyzed by ${result.provider}/${result.model} in ${(result.elapsedMs / 1000).toFixed(1)}s]\n${note ? `${note}\n` : ''}${result.description}`;
	} catch (error) {
		if (error instanceof VisionUnavailableError) {
			return error.message;
		}
		return `Image analysis failed: ${formatError(error)}`;
	}
};

const analyzeImageCoreTool = tool({
	description:
		'See an image file (screenshot, diagram, photo) or pages of a PDF, and get a description or the answer to a question. For a PDF, use read_file first: it returns the text. Use this for scanned pages, drawings, charts and layout.',
	inputSchema: jsonSchema<AnalyzeImageArgs>({
		type: 'object',
		properties: {
			path: {
				type: 'string',
				description: 'The path to the image or PDF file.',
			},
			pages: {
				type: 'string',
				description: `Optional, PDF only: pages to see, such as "3" or "2,4-5", at most ${MAX_PDF_PAGE_IMAGES}. Defaults to the first page.`,
			},
			question: {
				type: 'string',
				description:
					'Optional: a specific question about the image. Defaults to a general description request.',
			},
		},
		required: ['path'],
	}),
	execute: async (
		args: AnalyzeImageArgs,
		options: {toolCallId: string; messages: unknown[]},
	) => {
		return await executeAnalyzeImage(args, options as ToolExecutionContext);
	},
});

function AnalyzeImageFormatter({
	args,
}: {
	args: {path?: string; question?: string; pages?: string};
}): React.ReactElement {
	const {colors} = useTheme();
	return (
		<Box flexDirection="column" marginBottom={1}>
			<Text color={colors.tool}>⚒ analyze_image</Text>
			<Box>
				<Text color={colors.secondary}>Path: </Text>
				<Text color={colors.text}>
					{args.path ?? 'unknown'}
					{args.pages ? ` (page ${args.pages})` : ''}
				</Text>
			</Box>
			{args.question && (
				<Box>
					<Text color={colors.secondary}>Question: </Text>
					<Text color={colors.text}>{args.question}</Text>
				</Box>
			)}
		</Box>
	);
}

const analyzeImageFormatter = (
	args: {path?: string; question?: string; pages?: string},
	_result?: string,
): React.ReactElement => <AnalyzeImageFormatter args={args} />;

const analyzeImageValidator = async (
	args: AnalyzeImageArgs,
): Promise<{valid: true} | {valid: false; error: string}> => {
	const cwd = getSafeSessionCwd();
	const root = getProjectRoot();
	if (!isValidFilePath(args.path, root)) {
		return {
			valid: false,
			error: `Invalid file path: "${args.path}". Path must be within the project directory.`,
		};
	}

	try {
		resolveFilePath(args.path, cwd, root);
	} catch (error) {
		return {
			valid: false,
			error: `Path validation failed: ${formatError(error)}`,
		};
	}

	if (!mediaTypeForPath(args.path) && !isPdfPath(args.path)) {
		return {
			valid: false,
			error: `"${args.path}" is not a supported image type. Supported: .png, .jpg, .jpeg, .gif, .webp, .pdf.`,
		};
	}

	return {valid: true};
};

export const analyzeImageTool: PdmCodeToolExport = {
	name: 'analyze_image' as const,
	tool: analyzeImageCoreTool,
	formatter: analyzeImageFormatter,
	validator: analyzeImageValidator,
	readOnly: true,
};
