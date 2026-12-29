import {Box, Text, useInput} from 'ink';
import {StyledSelectInput} from '@/components/ui/styled-select-input';
import {TitledBoxWithPreferences} from '@/components/ui/titled-box';
import {updateConfigValue} from '@/config/config-writer';
import {getAppConfig, reloadAppConfig} from '@/config/index';
import {useResponsiveTerminal} from '@/hooks/useTerminalWidth';
import {useTheme} from '@/hooks/useTheme';

const VISIBLE_MODELS = 10;

/**
 * The model for subagents that name none of their own: the main model, or any
 * configured one. Persists atomically to pdm.subagentModel in
 * agents.config.json and applies to the next subagent.
 */
export function SettingsSubagentModelPanel({
	onBack,
	onCancel,
}: {
	onBack: () => void;
	onCancel: () => void;
}) {
	const {colors} = useTheme();
	const {boxWidth, isNarrow} = useResponsiveTerminal();
	const {providers = [], subagentModel} = getAppConfig();

	useInput((_, key) => {
		if (key.escape) onCancel();
		if (key.shift && key.tab) onBack();
	});

	const choices = [
		undefined,
		...providers.flatMap(provider =>
			provider.models.map(model => ({provider: provider.name, model})),
		),
	];
	const current = choices.findIndex(
		choice =>
			choice?.provider === subagentModel?.provider &&
			choice?.model === subagentModel?.model,
	);
	const items = choices.map((choice, index) => ({
		label: `${choice ? `${choice.model} (${choice.provider})` : 'Same as the main model'}${index === current ? ' *' : ''}`,
		value: String(index),
	}));

	const handleSelect = (item: {value: string}) => {
		updateConfigValue('subagentModel', choices[Number(item.value)]);
		reloadAppConfig();
		onBack();
	};

	return (
		<TitledBoxWithPreferences
			title={isNarrow ? 'Subagent Model' : 'Settings · Subagent Model'}
			width={isNarrow ? '100%' : boxWidth}
			borderColor={colors.primary}
			paddingX={2}
			paddingY={1}
			flexDirection="column"
			marginBottom={1}
		>
			<Box marginBottom={1}>
				<Text color={colors.secondary}>
					Subagents search and read for the main model. One that names its own
					model keeps it.
				</Text>
			</Box>
			<StyledSelectInput
				items={items}
				limit={VISIBLE_MODELS}
				initialIndex={Math.max(0, current)}
				onSelect={handleSelect}
			/>
			<Box marginTop={1}>
				<Text color={colors.secondary}>
					Enter to apply · Shift+Tab back · Esc back
				</Text>
			</Box>
		</TitledBoxWithPreferences>
	);
}
