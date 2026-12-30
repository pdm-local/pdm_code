import {loadPreferences} from '@/config/preferences';
import {
	type AIProviderConfig,
	type ModelParameters,
	REASONING_EFFORTS,
	type ReasoningEffort,
} from '@/types/config';

/** Levels a model accepts, as its server said, and the ones it refused. */
interface AcceptedEfforts {
	levels: ReasoningEffort[];
	refused: Set<ReasoningEffort>;
}

const accepted = new Map<string, AcceptedEfforts>();

function modelKey(provider: AIProviderConfig, model: string): string {
	return `${provider.config.baseURL ?? provider.name} ${model}`;
}

/** Exposed for tests. */
export function resetAcceptedEfforts(): void {
	accepted.clear();
}

/** Remember which levels a model accepts, when its server lists them. */
export function setAcceptedEfforts(
	provider: AIProviderConfig,
	model: string,
	levels: ReasoningEffort[],
): void {
	accepted.set(modelKey(provider, model), {levels, refused: new Set()});
}

/** Pick the level words out of a text, lowest first. */
export function effortsIn(text: string): ReasoningEffort[] {
	const words = new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
	return REASONING_EFFORTS.filter(level => words.has(level));
}

/**
 * The level to send for a model: the one from `/effort`, else from tune, else
 * from the provider's `reasoningEfforts`. A level the server is known to
 * refuse becomes the nearest lower one it accepts, or the lowest it has.
 */
export function resolveReasoningEffort(
	provider: AIProviderConfig,
	model: string,
	modelParameters?: ModelParameters,
): ReasoningEffort | undefined {
	const wanted =
		loadPreferences().reasoningEfforts?.[provider.name]?.[model] ??
		modelParameters?.reasoningEffort ??
		provider.reasoningEfforts?.[model];
	// A level written by hand in a settings file may be misspelled.
	if (!wanted || !REASONING_EFFORTS.includes(wanted)) return undefined;

	const known = accepted.get(modelKey(provider, model));
	if (!known || known.levels.includes(wanted)) return wanted;
	// Servers turn thinking off by other means than the model's own levels.
	if (wanted === 'off' && !known.refused.has('off')) return wanted;

	const thinking = known.levels.filter(level => level !== 'off');
	const rank = REASONING_EFFORTS.indexOf(wanted);
	return (
		thinking.filter(level => REASONING_EFFORTS.indexOf(level) < rank).at(-1) ??
		thinking[0]
	);
}

function errorText(error: unknown): string {
	if (!(error instanceof Error)) return '';
	const {responseBody, cause} = error as {
		responseBody?: unknown;
		cause?: unknown;
	};
	return [
		error.message,
		typeof responseBody === 'string' ? responseBody : '',
		cause === error ? '' : errorText(cause),
	].join('\n');
}

/**
 * Learn from a server that refused the level just sent. Returns true when the
 * next request would send something else, so repeating it makes sense.
 */
export function learnFromEffortError(
	provider: AIProviderConfig,
	model: string,
	sent: ReasoningEffort | undefined,
	errors: unknown[],
): boolean {
	if (!sent) return false;
	const text = errors.map(errorText).join('\n');
	const match =
		/reasoning[ _.]?effort[^\n]*?(?:supported (?:levels|values|efforts)|must be|expected one of)([^\n]*)/i.exec(
			text,
		);
	if (!match) return false;

	const refused = new Set(accepted.get(modelKey(provider, model))?.refused);
	refused.add(sent);
	accepted.set(modelKey(provider, model), {
		levels: effortsIn(match[1] ?? '').filter(level => !refused.has(level)),
		refused,
	});
	return true;
}
