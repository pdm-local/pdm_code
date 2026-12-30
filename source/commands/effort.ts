import {createStubCommand} from '@/commands/create-stub-command';

/**
 * The /effort command sets how much the current model thinks before it
 * answers. The logic is in handleEffortCommand(), which needs the app state.
 *
 * Usage:
 * /effort            - Show the level and the ones this model accepts
 * /effort <level>    - off, minimal, low, medium, high, xhigh or max
 * /effort --reset    - Back to the model's own default
 */
export const effortCommand = createStubCommand(
	'effort',
	'Set how much the current model thinks (e.g. /effort xhigh, --reset for its default)',
);
