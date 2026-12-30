import {
	effortsIn,
	resolveReasoningEffort,
	setAcceptedEfforts,
} from '@/ai-sdk-client/chat/reasoning-effort';
import {updateReasoningEffort} from '@/config/preferences';
import {DELAY_COMMAND_COMPLETE_MS} from '@/constants';
import {getServerEffortLevels} from '@/models/index';
import {REASONING_EFFORTS, type ReasoningEffort} from '@/types/config';
import type {MessageSubmissionOptions} from '@/types/index';
import {errorMsg, infoMsg, successMsg} from '@/utils/message-factory';

/**
 * Handles /effort command. Returns true if handled.
 *
 * The level is saved per model, because models differ in the levels they
 * accept and in how much thinking helps them.
 */
export async function handleEffortCommand(
	commandParts: string[],
	options: MessageSubmissionOptions,
): Promise<boolean> {
	if (commandParts[0] !== 'effort') return false;

	const {onAddToChatQueue, onCommandComplete, provider, model} = options;
	const wanted = commandParts[1]?.toLowerCase();

	const answer = async () => {
		if (wanted === '--reset') {
			updateReasoningEffort(provider, model, null);
			return successMsg(
				`${model} thinks at its own default level again.`,
				'effort-reset',
			);
		}
		if (wanted && !REASONING_EFFORTS.includes(wanted as ReasoningEffort)) {
			return errorMsg(
				`Unknown level "${wanted}". Use one of: ${REASONING_EFFORTS.join(', ')}.`,
				'effort-error',
			);
		}
		if (wanted) {
			updateReasoningEffort(provider, model, wanted as ReasoningEffort);
		}

		const config = options.client?.getProviderConfig();
		const listed = await getServerEffortLevels(
			config?.config.baseURL,
			model,
			config?.config.apiKey,
		);
		const levels = effortsIn(listed?.join(' ') ?? '');
		if (config && levels.length > 0) setAcceptedEfforts(config, model, levels);
		const used = config && resolveReasoningEffort(config, model);
		const accepts =
			levels.length > 0 ? ` This model accepts: ${levels.join(', ')}.` : '';

		if (!wanted) {
			return infoMsg(
				`Thinking level of ${model}: ${used ?? "the model's own default"}.${accepts}`,
				'effort-info',
			);
		}
		return used && used !== wanted
			? successMsg(
					`${model} has no level "${wanted}", so it uses "${used}".${accepts}`,
					'effort-set',
				)
			: successMsg(`${model} now thinks at level "${wanted}".`, 'effort-set');
	};

	onAddToChatQueue(await answer());
	setTimeout(() => onCommandComplete?.(), DELAY_COMMAND_COMPLETE_MS);
	return true;
}
