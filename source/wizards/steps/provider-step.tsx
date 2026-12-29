import {Box, Text, useInput} from 'ink';
import Spinner from 'ink-spinner';
import {useEffect, useRef, useState} from 'react';
import {StyledSelectInput} from '@/components/ui/styled-select-input';
import {getColors} from '@/config/index';
import {useResponsiveTerminal} from '@/hooks/useTerminalWidth';
import {getOllamaNumCtx} from '@/models/ollama-capabilities';
import {detectHardware, fitsInMemory} from '@/setup/hardware';
import type {ModeProviderConfig, ProviderConfig} from '../../types/config';
import {
	PROVIDER_TEMPLATES,
	type ProviderTemplate,
} from '../templates/provider-templates';
import {
	type ApiCompatibility,
	type FetchedModel,
	fetchModels,
} from '../utils/fetch-models';
import {FieldInputView} from './field-input-view';
import {ModelSelectionList} from './model-selection-list';
import {ServerLocationStep} from './server-location-step';
import {useListLimit} from './use-list-limit';
import {useWizardForm} from './use-wizard-form';

interface ProviderStepProps {
	onComplete: (providers: ProviderConfig[]) => void;
	onBack?: () => void;
	onDelete?: () => void;
	/**
	 * Opens the mode-specific provider step. When omitted, that entry is left
	 * out of the menu entirely, it is an advanced option, so callers that
	 * don't support it (or don't want it) simply don't pass a handler.
	 */
	onConfigureModes?: (providers: ProviderConfig[]) => void;
	/** The model chosen for subagents; undefined means the main model. */
	onSubagentModel?: (choice: ModeProviderConfig | undefined) => void;
	existingProviders?: ProviderConfig[];
	configExists?: boolean;
	/**
	 * Open straight into the edit/delete choice for this provider instead of the
	 * template menu. Matched by name rather than index: the caller (the settings
	 * panel) lists the resolved config, while this step lists whichever config
	 * file the wizard loaded, so positions need not line up. An unknown name
	 * falls back to the normal menu.
	 */
	initialEditName?: string;
}

function findProviderIndex(
	providers: ProviderConfig[] | undefined,
	name: string | undefined,
): number | null {
	if (!name || !providers) return null;
	const index = providers.findIndex(provider => provider.name === name);
	return index === -1 ? null : index;
}

type Mode =
	| 'select-template-or-custom'
	| 'template-selection'
	| 'server-location'
	| 'reading-context'
	| 'edit-selection'
	| 'edit-or-delete'
	| 'field-input'
	| 'fetching-models'
	| 'model-selection'
	| 'main-model'
	| 'subagent-model'
	| 'done';

interface TemplateOption {
	label: string;
	value: string;
}

/**
 * Find the best matching template for an existing provider config.
 * Match by id, name, or baseUrl, then fall back to custom.
 */
export function findTemplateForProvider(
	provider: ProviderConfig,
): ProviderTemplate | undefined {
	// Match by template id or name
	const byId = PROVIDER_TEMPLATES.find(t => t.id === provider.name);
	if (byId) return byId;
	const byName = PROVIDER_TEMPLATES.find(t => t.name === provider.name);
	if (byName) return byName;

	// Match by baseUrl, each non-custom template has a unique hardcoded baseUrl
	if (provider.baseUrl) {
		for (const template of PROVIDER_TEMPLATES) {
			if (template.id === 'custom') continue;
			try {
				const config = template.buildConfig({
					providerName: '_',
					model: '_',
					apiKey: '_',
					baseUrl: '_',
				});
				if (config.baseUrl === provider.baseUrl) return template;
			} catch {
				// Skip templates that fail with placeholder data
			}
		}
	}

	return PROVIDER_TEMPLATES.find(t => t.id === 'custom');
}

/**
 * Record how many tokens each model is actually served with, from the model
 * list where the server says it there, or else from Ollama's `/api/show`.
 *
 * Probes run together: they share one memoized `/api/show` per model, so the
 * cost is roughly a single round trip rather than one per model. A model the
 * server will not answer for is left out entirely, because a guessed window is
 * the exact failure this is meant to prevent.
 */
async function attachContextWindows(
	provider: ProviderConfig,
	listed: FetchedModel[],
): Promise<ProviderConfig> {
	const probed = await Promise.all(
		provider.models.map(async model => ({
			model,
			tokens:
				listed.find(entry => entry.id === model)?.contextLength ??
				(await getOllamaNumCtx(provider.baseUrl, model)),
		})),
	);

	const contextWindows: Record<string, number> = {};
	for (const {model, tokens} of probed) {
		if (tokens !== null) contextWindows[model] = tokens;
	}

	if (Object.keys(contextWindows).length === 0) return provider;
	return {...provider, contextWindows};
}

function isThisComputer(baseUrl: string): boolean {
	return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(baseUrl);
}

/** What helps to choose a model: its context, and whether it is too big here. */
async function describeModels(
	baseUrl: string,
	models: FetchedModel[],
): Promise<Record<string, string>> {
	// Another computer's server has its own memory: ours says nothing about it.
	const hardware = isThisComputer(baseUrl) ? await detectHardware() : null;
	const notes: Record<string, string> = {};
	for (const {id, contextLength, sizeBytes} of models) {
		const parts: string[] = [];
		if (contextLength) {
			parts.push(`${Math.round(contextLength / 1024)}k context`);
		}
		if (sizeBytes) parts.push(`${(sizeBytes / 1e9).toFixed(1)} GB`);
		if (sizeBytes && hardware && !fitsInMemory(sizeBytes, hardware)) {
			parts.push('may be too big for this computer');
		}
		if (parts.length > 0) notes[id] = parts.join(', ');
	}
	return notes;
}

export function ProviderStep({
	onComplete,
	onBack,
	onDelete,
	onConfigureModes,
	onSubagentModel,
	existingProviders,
	configExists = false,
	initialEditName,
}: ProviderStepProps) {
	const colors = getColors();
	const {isNarrow} = useResponsiveTerminal();
	const listLimit = useListLimit();
	const [providers, setProviders] = useState<ProviderConfig[]>(
		existingProviders || [],
	);

	// Update providers when existingProviders prop changes,
	// checking length/contents instead of reference if it's undefined
	useEffect(() => {
		if (existingProviders) {
			setProviders(existingProviders);
		}
	}, [existingProviders]);

	const [mode, setMode] = useState<Mode>(() =>
		findProviderIndex(existingProviders, initialEditName) === null
			? 'select-template-or-custom'
			: 'edit-or-delete',
	);
	const {
		selectedTemplate,
		currentFieldIndex,
		fieldAnswers,
		setFieldAnswers,
		currentValue,
		setCurrentValue,
		error,
		setError,
		inputKey,
		beginTemplate,
		loadField,
		resetForm,
		bumpInputKey,
	} = useWizardForm<ProviderTemplate>();
	const [cameFromCustom, setCameFromCustom] = useState(false);
	const [editingIndex, setEditingIndex] = useState<number | null>(() =>
		findProviderIndex(existingProviders, initialEditName),
	);
	const [fetchedModels, setFetchedModels] = useState<FetchedModel[]>([]);
	const [modelNotes, setModelNotes] = useState<Record<string, string>>({});
	// A finished provider with several models, waiting for the model questions.
	const [pending, setPending] = useState<ProviderConfig | null>(null);
	const [selectedModelIds, setSelectedModelIds] = useState<Set<string>>(
		new Set(),
	);

	// Ref to track if component is mounted (prevents setState after unmount)
	const isMountedRef = useRef(true);

	// Track mount status and cleanup on unmount
	useEffect(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);

	// Clear model-related state when template changes (prevents stale data leaking)
	// Note: We intentionally depend on selectedTemplate to trigger cleanup on template change
	useEffect(() => {
		// Only clear if we have a template (avoid clearing on initial mount with null)
		if (selectedTemplate !== null) {
			setFetchedModels([]);
			setSelectedModelIds(new Set());
		}
	}, [selectedTemplate]);

	const initialOptions =
		providers.length > 0
			? [
					{label: 'Add another provider', value: 'templates'},
					{label: 'Edit existing providers', value: 'edit'},
					...(onConfigureModes
						? [
								{
									label: 'Configure mode-specific providers',
									value: 'modes',
								},
							]
						: []),
					{label: 'Done & Save', value: 'done'},
					...(configExists && onDelete
						? [{label: 'Delete config file', value: 'delete'}]
						: []),
				]
			: [
					{label: 'Enter the URL of a model server', value: 'model-server'},
					{label: 'Choose from common templates', value: 'templates'},
					{label: 'Add custom provider manually', value: 'custom'},
				];

	const getTemplateOptions = (): TemplateOption[] => [
		...PROVIDER_TEMPLATES.map(template => ({
			label: template.name,
			value: template.id,
		})),
		...(providers.length > 0 ? [{label: 'Done & Save', value: 'done'}] : []),
	];

	const editOptions: TemplateOption[] = providers.map((provider, index) => ({
		label: provider.name,
		value: `edit-${index}`,
	}));

	const handleInitialSelect = (item: {value: string}) => {
		if (item.value === 'templates') {
			setMode('template-selection');
			setCameFromCustom(false);
		} else if (item.value === 'custom' || item.value === 'model-server') {
			const customTemplate = PROVIDER_TEMPLATES.find(t => t.id === item.value);
			if (customTemplate) {
				beginTemplate(customTemplate);
				setMode('field-input');
				setCameFromCustom(true);
			}
		} else if (item.value === 'edit') {
			setMode('edit-selection');
		} else if (item.value === 'modes' && onConfigureModes) {
			onConfigureModes(providers);
		} else if (item.value === 'done') {
			onComplete(providers);
		} else if (item.value === 'delete' && onDelete) {
			onDelete();
		}
	};

	const handleTemplateSelect = (item: TemplateOption) => {
		if (item.value === 'done') {
			onComplete(providers);
			return;
		}

		// Adding new provider
		const template = PROVIDER_TEMPLATES.find(t => t.id === item.value);
		if (template) {
			setEditingIndex(null); // Not editing
			beginTemplate(template);
			setCameFromCustom(false);
			// A server the user hosts may be on another of their machines, so ask
			// where it is before asking for a URL. Editing skips this: the address
			// is already known and re-probing would just be in the way.
			setMode(template.localServer ? 'server-location' : 'field-input');
		}
	};

	const handleEditSelect = (item: TemplateOption) => {
		if (item.value.startsWith('edit-')) {
			const index = Number.parseInt(item.value.replace('edit-', ''), 10);
			setEditingIndex(index);
			setMode('edit-or-delete');
		}
	};

	const handleEditOrDeleteChoice = (item: {value: string}) => {
		if (item.value === 'delete' && editingIndex !== null) {
			const newProviders = providers.filter((_, i) => i !== editingIndex);
			setProviders(newProviders);
			setEditingIndex(null);
			setMode('select-template-or-custom');
			return;
		}

		if (item.value === 'edit' && editingIndex !== null) {
			const provider = providers[editingIndex];
			if (provider) {
				const template = findTemplateForProvider(provider);

				if (template) {
					const answers: Record<string, string> = {};
					if (provider.name) answers.providerName = provider.name;
					if (provider.baseUrl) answers.baseUrl = provider.baseUrl;
					if (provider.apiKey) answers.apiKey = provider.apiKey;
					if (provider.models) answers.model = provider.models.join(', ');

					beginTemplate(template, answers);
					setMode('field-input');
					setCameFromCustom(false);
				}
			}
		}
	};

	// `overrideValue` lets boolean SelectInput pass its chosen value straight
	// in, the state update for `currentValue` is async, so reading from state
	// after a SelectInput.onSelect would still see the stale value.
	const handleFieldSubmit = (overrideValue?: string) => {
		if (!selectedTemplate) return;

		const currentField = selectedTemplate.fields[currentFieldIndex];
		if (!currentField) return;

		const submittedValue =
			overrideValue !== undefined ? overrideValue : currentValue;

		// Validate required fields
		if (currentField.required && !submittedValue.trim()) {
			setError('This field is required');
			return;
		}

		// Validate duplicate provider names
		if (currentField.name === 'providerName' && submittedValue.trim()) {
			const nameLower = submittedValue.trim().toLowerCase();
			const isDuplicate = providers.some(
				(p, i) => p.name.toLowerCase() === nameLower && i !== editingIndex,
			);
			if (isDuplicate) {
				setError(`A provider named '${submittedValue.trim()}' already exists`);
				return;
			}
		}

		// Validate with custom validator
		if (currentField.validator && submittedValue.trim()) {
			const validationError = currentField.validator(submittedValue);
			if (validationError) {
				setError(validationError);
				return;
			}
		}

		// Save answer
		const newAnswers = {
			...fieldAnswers,
			[currentField.name]: submittedValue.trim(),
		};
		setFieldAnswers(newAnswers);
		setError(null);

		// Move to next field or complete
		if (currentFieldIndex < selectedTemplate.fields.length - 1) {
			const nextField = selectedTemplate.fields[currentFieldIndex + 1];

			// Auto-fetch models when we reach the model field
			if (nextField?.name === 'model') {
				handleFetchModels(newAnswers);
				return;
			}

			loadField(selectedTemplate, currentFieldIndex + 1, newAnswers);
		} else {
			// Validate models array is not empty before building config
			const modelsValue = newAnswers.model || '';
			const modelsArray = modelsValue
				.split(',')
				.map(m => m.trim())
				.filter(Boolean);
			if (modelsArray.length === 0) {
				setError('At least one model name is required');
				return;
			}

			// Build config and add/update provider
			try {
				const providerConfig = selectedTemplate.buildConfig(newAnswers);

				finishProvider(providerConfig);
			} catch (err) {
				setError(
					err instanceof Error ? err.message : 'Failed to build configuration',
				);
			}
		}
	};

	const goToManualModelInput = (
		answers: Record<string, string>,
		errorMsg?: string,
	) => {
		if (!selectedTemplate) return;
		const modelFieldIndex = selectedTemplate.fields.findIndex(
			f => f.name === 'model',
		);
		if (modelFieldIndex >= 0) {
			loadField(selectedTemplate, modelFieldIndex, answers);
			if (errorMsg) {
				setError(
					`Model discovery failed:\n${errorMsg}\n\nEnter model name(s) manually.`,
				);
			} else {
				setError(null);
			}
			setMode('field-input');
		}
	};

	const handleFetchModels = async (answers: Record<string, string>) => {
		if (!selectedTemplate) return;

		// Build a partial config to get the baseUrl, apiKey, and sdkProvider
		const partialConfig = selectedTemplate.buildConfig({
			...answers,
			model: '_',
		});
		const baseUrl = partialConfig.baseUrl;
		const apiKey = partialConfig.apiKey;
		const sdkProvider = partialConfig.sdkProvider;

		// Skip fetch for providers requiring special auth flows
		if (
			!baseUrl ||
			sdkProvider === 'github-copilot' ||
			sdkProvider === 'chatgpt-codex'
		) {
			goToManualModelInput(answers);
			return;
		}

		// Determine API compatibility from sdkProvider or template id
		let apiCompatibility: ApiCompatibility = 'openai-compatible';
		if (
			selectedTemplate.id === 'ollama' ||
			(selectedTemplate.id === 'model-server' &&
				new URL(baseUrl).port === '11434')
		) {
			apiCompatibility = 'ollama';
		} else if (sdkProvider === 'anthropic') {
			apiCompatibility = 'anthropic';
		} else if (sdkProvider === 'google') {
			apiCompatibility = 'google';
		}

		setMode('fetching-models');

		try {
			const ownServer =
				selectedTemplate.localServer || selectedTemplate.readsContext;
			const result = await fetchModels(baseUrl, apiCompatibility, apiKey, {
				// The first contact over a VPN or with a sleeping machine is slow.
				timeoutMs: ownServer ? 20_000 : undefined,
			});

			if (!isMountedRef.current) return;

			if (result.success && result.models.length > 0) {
				const notes = await describeModels(baseUrl, result.models);
				if (!isMountedRef.current) return;
				setModelNotes(notes);
				setFetchedModels(result.models);
				setSelectedModelIds(new Set());
				setError(null);
				setMode('model-selection');
				return;
			}

			if (!isMountedRef.current) return;
			const errorMessage = result.error || 'No models returned from provider';
			goToManualModelInput(answers, errorMessage);
			return;
		} catch (err) {
			if (!isMountedRef.current) return;
			const errorMessage = err instanceof Error ? err.message : String(err);
			goToManualModelInput(answers, errorMessage);
			return;
		}
	};

	const handleModelToggle = (modelId: string) => {
		setSelectedModelIds(prev => {
			const newSet = new Set(prev);
			if (newSet.has(modelId)) {
				newSet.delete(modelId);
			} else {
				newSet.add(modelId);
			}
			return newSet;
		});
	};

	const handleSelectAllModels = () => {
		setSelectedModelIds(prev => {
			if (prev.size === fetchedModels.length) {
				// Deselect all
				return new Set();
			} else {
				// Select all
				return new Set(fetchedModels.map(m => m.id));
			}
		});
	};

	const handleModelSelectionComplete = () => {
		if (selectedModelIds.size === 0) {
			setError('Please select at least one model');
			return;
		}

		// Save selected models to fieldAnswers
		const selectedModels = Array.from(selectedModelIds).join(', ');
		const newAnswers: Record<string, string> = {
			...fieldAnswers,
			model: selectedModels,
		};
		setFieldAnswers(newAnswers);
		setError(null);

		// Find the model field index and continue to the next field or complete
		if (!selectedTemplate) return;

		const modelFieldIndex = selectedTemplate.fields.findIndex(
			f => f.name === 'model',
		);

		if (modelFieldIndex < selectedTemplate.fields.length - 1) {
			// There are more fields after model
			loadField(selectedTemplate, modelFieldIndex + 1, newAnswers);
			setMode('field-input');
		} else {
			// Model was the last field - build config
			try {
				const providerConfig = selectedTemplate.buildConfig(newAnswers);

				finishProvider(providerConfig);
			} catch (err) {
				setError(
					err instanceof Error ? err.message : 'Failed to build configuration',
				);
			}
		}
	};

	/**
	 * Read the context sizes, then ask which model leads and which one the
	 * subagents use. One model leaves nothing to ask.
	 */
	const finishProvider = (providerConfig: ProviderConfig) => {
		const askOrStore = (provider: ProviderConfig) => {
			if (provider.models.length > 1) {
				setPending(provider);
				setMode('main-model');
			} else {
				commitProvider(provider);
			}
		};
		// A self-hosted server serves each model at its own context size, which
		// differs between machines. Record it so the agent budgets against the
		// real window instead of silently overrunning it.
		const readsContext =
			selectedTemplate?.localServer || selectedTemplate?.readsContext;
		if (!readsContext || !providerConfig.baseUrl) {
			askOrStore(providerConfig);
			return;
		}
		setMode('reading-context');
		void attachContextWindows(providerConfig, fetchedModels).then(provider => {
			if (isMountedRef.current) askOrStore(provider);
		});
	};

	const handleMainModel = (item: {value: string}) => {
		if (!pending) return;
		// The first model of a provider is the one a new session starts with.
		const others = pending.models.filter(model => model !== item.value);
		setPending({...pending, models: [item.value, ...others]});
		setMode('subagent-model');
	};

	const handleSubagentModel = (item: {value: string}) => {
		if (!pending) return;
		onSubagentModel?.(
			item.value === pending.models[0]
				? undefined
				: {provider: pending.name, model: item.value},
		);
		commitProvider(pending);
	};

	/**
	 * Store a finished provider and return to the root menu: it offers
	 * "Done & Save" up front, while the template list buries it off screen.
	 */
	const commitProvider = (providerConfig: ProviderConfig) => {
		if (editingIndex !== null) {
			const newProviders = [...providers];
			newProviders[editingIndex] = providerConfig;
			setProviders(newProviders);
		} else {
			setProviders([...providers, providerConfig]);
		}
		resetForm();
		setPending(null);
		setEditingIndex(null);
		setFetchedModels([]);
		setSelectedModelIds(new Set());
		setMode('select-template-or-custom');
	};

	const handleModelSelectionBack = () => {
		if (!selectedTemplate) return;
		const modelFieldIndex = selectedTemplate.fields.findIndex(
			f => f.name === 'model',
		);
		const prevIndex = modelFieldIndex > 0 ? modelFieldIndex - 1 : 0;
		loadField(selectedTemplate, prevIndex, fieldAnswers);
		setFetchedModels([]);
		setSelectedModelIds(new Set());
		setError(null);
		setMode('field-input');
	};

	useInput((_input, key) => {
		// Handle Shift+Tab for going back
		if (key.shift && key.tab) {
			if (mode === 'field-input') {
				// In field input mode, check if we can go back to previous field
				if (currentFieldIndex > 0) {
					// Go back to previous field
					if (selectedTemplate) {
						loadField(selectedTemplate, currentFieldIndex - 1, fieldAnswers);
					}
					bumpInputKey(); // Force remount to reset cursor position
					setError(null);
				} else {
					// At first field, go back based on where we came from
					if (editingIndex !== null) {
						// Was editing, go back to edit-or-delete choice
						setMode('edit-or-delete');
					} else if (cameFromCustom) {
						// Came from custom selection, go back to initial choice
						setMode('select-template-or-custom');
					} else {
						// Came from template selection, go back there
						setMode('template-selection');
					}
					resetForm();
				}
			} else if (mode === 'subagent-model') {
				setMode('main-model');
			} else if (mode === 'main-model') {
				setMode(fetchedModels.length > 0 ? 'model-selection' : 'field-input');
			} else if (mode === 'template-selection') {
				// In template selection, go back to initial choice
				setMode('select-template-or-custom');
			} else if (mode === 'edit-or-delete') {
				// In edit-or-delete, go back to edit selection
				setEditingIndex(null);
				setMode('edit-selection');
			} else if (mode === 'edit-selection') {
				// In edit selection, go back to initial choice
				setMode('select-template-or-custom');
			} else if (mode === 'select-template-or-custom') {
				// At root level, call parent's onBack
				if (onBack) {
					onBack();
				}
			}
			return;
		}

		if (mode === 'server-location' && key.escape) {
			// Back to the provider list, same as escaping out of field input.
			setMode('template-selection');
			resetForm();
			return;
		}

		if (mode === 'field-input') {
			// Boolean fields render a SelectInput which has its own Enter
			// handler; let it take submission so the chosen value isn't lost
			// to the global handler reading stale state.
			const currentField = selectedTemplate?.fields[currentFieldIndex];
			if (key.return && currentField?.type !== 'boolean') {
				handleFieldSubmit();
			} else if (key.escape) {
				// Go back to template selection
				setMode('template-selection');
				resetForm();
			}
		}
	});

	if (mode === 'select-template-or-custom') {
		return (
			<Box flexDirection="column">
				<Box marginBottom={1}>
					<Text bold color={colors.primary}>
						Let's add AI providers. Would you like to use a template?
					</Text>
				</Box>
				{providers.length > 0 && (
					<Box marginBottom={1}>
						<Text color={colors.success}>
							{providers.length} provider(s) already added
						</Text>
					</Box>
				)}
				<StyledSelectInput
					items={initialOptions}
					onSelect={(item: {value: string}) => handleInitialSelect(item)}
				/>
			</Box>
		);
	}

	if (mode === 'template-selection') {
		return (
			<Box flexDirection="column">
				<Box marginBottom={1}>
					<Text bold color={colors.primary}>
						Choose a provider template:
					</Text>
				</Box>
				{providers.length > 0 && (
					<Box marginBottom={1}>
						<Text color={colors.success}>
							Added: {providers.map(p => p.name).join(', ')}
						</Text>
					</Box>
				)}
				<StyledSelectInput
					items={getTemplateOptions()}
					limit={listLimit}
					onSelect={(item: TemplateOption) => handleTemplateSelect(item)}
				/>
				<Box marginTop={1}>
					<Text color={colors.secondary}>
						Up/Down: navigate (list scrolls) | Enter: select
					</Text>
				</Box>
			</Box>
		);
	}

	if (mode === 'edit-selection') {
		return (
			<Box flexDirection="column">
				<Box marginBottom={1}>
					<Text bold color={colors.primary}>
						Select a provider to edit:
					</Text>
				</Box>
				<StyledSelectInput
					items={editOptions}
					limit={listLimit}
					onSelect={(item: TemplateOption) => handleEditSelect(item)}
				/>
			</Box>
		);
	}

	if (mode === 'edit-or-delete') {
		const provider = editingIndex !== null ? providers[editingIndex] : null;
		const editOrDeleteOptions = [
			{label: 'Edit this provider', value: 'edit'},
			{label: 'Delete this provider', value: 'delete'},
		];

		return (
			<Box flexDirection="column">
				<Box marginBottom={1}>
					<Text bold color={colors.primary}>
						{provider?.name} - What would you like to do?
					</Text>
				</Box>
				<StyledSelectInput
					items={editOrDeleteOptions}
					onSelect={(item: {value: string}) => handleEditOrDeleteChoice(item)}
				/>
			</Box>
		);
	}

	if (mode === 'reading-context') {
		return (
			<Box>
				<Text color={colors.primary}>
					<Spinner type="dots" />
				</Text>
				<Text color={colors.secondary}> Reading model context sizes...</Text>
			</Box>
		);
	}

	if ((mode === 'main-model' || mode === 'subagent-model') && pending) {
		const isMain = mode === 'main-model';
		const [main, ...others] = pending.models;
		const items = isMain
			? pending.models.map(model => ({label: model, value: model}))
			: [
					{label: `Same as the main model (${main})`, value: main ?? ''},
					...others.map(model => ({label: model, value: model})),
				];
		return (
			<Box flexDirection="column">
				<Box marginBottom={1}>
					<Text bold color={colors.primary}>
						{isMain
							? 'Which model should lead?'
							: 'Which model should the subagents use?'}
					</Text>
				</Box>
				<StyledSelectInput
					key={mode}
					items={items}
					limit={listLimit}
					onSelect={isMain ? handleMainModel : handleSubagentModel}
				/>
				<Box marginTop={1}>
					<Text color={colors.secondary}>
						{isMain
							? 'It talks to you and plans the work.'
							: 'They search and read for the main model. Change this later in /settings providers.'}
					</Text>
				</Box>
			</Box>
		);
	}

	if (mode === 'server-location' && selectedTemplate) {
		const baseUrlField = selectedTemplate.fields.find(
			f => f.name === 'baseUrl',
		);
		return (
			<ServerLocationStep
				serverName={selectedTemplate.name}
				defaultBaseUrl={baseUrlField?.default ?? ''}
				onSelect={baseUrl => {
					// Re-seed the form so the base URL field arrives filled in; the
					// user still sees and can edit it.
					beginTemplate(selectedTemplate, {baseUrl});
					setMode('field-input');
				}}
				onManual={() => setMode('field-input')}
			/>
		);
	}

	if (mode === 'field-input' && selectedTemplate) {
		const currentField = selectedTemplate.fields[currentFieldIndex];
		if (!currentField) return null;

		return (
			<FieldInputView
				templateName={selectedTemplate.name}
				currentField={currentField}
				fieldIndex={currentFieldIndex}
				fieldCount={selectedTemplate.fields.length}
				currentValue={currentValue}
				error={error}
				isNarrow={isNarrow}
				inputKey={inputKey}
				colors={colors}
				onChange={setCurrentValue}
				onSubmit={handleFieldSubmit}
			/>
		);
	}

	if (mode === 'fetching-models' && selectedTemplate) {
		return (
			<Box flexDirection="column">
				<Box marginBottom={1}>
					<Text bold color={colors.primary}>
						{selectedTemplate.name} Configuration
					</Text>
				</Box>
				<Box>
					<Text color={colors.info}>
						<Spinner type="dots" /> Fetching models from{' '}
						{fieldAnswers.baseUrl || selectedTemplate.name}...
					</Text>
				</Box>
			</Box>
		);
	}

	if (mode === 'model-selection' && selectedTemplate) {
		return (
			<ModelSelectionList
				models={fetchedModels}
				notes={modelNotes}
				selectedIds={selectedModelIds}
				title={`${selectedTemplate.name} Configuration`}
				error={error}
				isNarrow={isNarrow}
				onToggle={handleModelToggle}
				onSelectAll={handleSelectAllModels}
				onDone={handleModelSelectionComplete}
				onBack={handleModelSelectionBack}
				onManualEntry={() => goToManualModelInput(fieldAnswers)}
			/>
		);
	}

	return null;
}
