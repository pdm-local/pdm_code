import {config as loadEnv} from 'dotenv';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';
import {type CliMode, VALID_MODES} from '@/app/types';
import {substituteEnvVars} from '@/config/env-substitution';
import {
	loadAllMCPConfigs,
	loadAllProviderConfigs,
} from '@/config/mcp-config-loader';
import {getConfigPath} from '@/config/paths';
import {
	getNotificationsPreference,
	loadPreferences,
} from '@/config/preferences';
import {defaultTheme, getThemeColors} from '@/config/themes';
import {isDirectoryTrusted} from '@/config/trust';
import {
	MAX_EMPTY_TURNS,
	MAX_MALFORMED_RETRIES,
	MAX_REPEATED_TOOL_CALLS,
	MAX_SUBAGENT_MINUTES,
	MAX_SUBAGENT_TURNS,
} from '@/constants';
import type {
	AppConfig,
	AutoCompactConfig,
	Colors,
	CompressionMode,
	CompressionStrategy,
	DevelopmentMode,
	ModeProviderConfig,
	NotificationsConfig,
	PasteConfig,
	ProviderConfig,
	RetryLimitsConfig,
	SubagentLimitsConfig,
	SystemPromptConfig,
	TuneConfig,
} from '@/types/index';
import {logError} from '@/utils/message-queue';
import {DEFAULT_SINGLE_LINE_PASTE_THRESHOLD} from '@/utils/paste-utils';
import {isPathInside, isRealPathInside} from '@/utils/path-validation';

let projectEnvLoaded = false;

/**
 * Load the working directory's .env (shell environment takes precedence).
 * The file is repo-controlled and can set PDM_* switches, so it is only read
 * once the directory is trusted: at import when trust already exists, or by
 * the caller right after the user grants it. Returns true when it loaded
 * something, so the caller knows to reload the app config.
 */
export function loadProjectEnv(
	trusted = isDirectoryTrusted(process.cwd()),
): boolean {
	if (projectEnvLoaded || !trusted) return false;
	const envPath = join(process.cwd(), '.env');
	if (!existsSync(envPath)) return false;

	projectEnvLoaded = true;
	loadEnv({path: envPath, quiet: true});
	return true;
}

loadProjectEnv();

// Hold a map of what config files are where
export const confDirMap: Record<string, string> = {};

// Find the closest config file for the requested configuration file
export function getClosestConfigFile(fileName: string): string {
	try {
		const configDir = getConfigPath();

		// If PDM_CONFIG_DIR is explicitly set, skip cwd and home checks
		// and use only the config directory (important for tests and explicit overrides)
		const isExplicitConfigDir = Boolean(process.env.PDM_CONFIG_DIR);

		if (!isExplicitConfigDir) {
			// First, lets check for a working directory config
			const cwdPath = join(process.cwd(), fileName); // nosemgrep
			if (existsSync(cwdPath)) {
				// nosemgrep
				confDirMap[fileName] = cwdPath; // nosemgrep

				return cwdPath; // nosemgrep
			}
		}

		// Last, lets look for an user level config.

		// If the file doesn't exist, create it
		const configPath = join(configDir, fileName); // nosemgrep
		if (!existsSync(configPath)) {
			// nosemgrep
			createDefaultConfFile(configDir, fileName);
		}

		confDirMap[fileName] = configPath; // nosemgrep

		return configPath; // nosemgrep
	} catch (error) {
		logError(`Failed to load ${fileName}: ${String(error)}`);
	}

	// The code should never hit this, but it makes the TS compiler happy.
	return fileName;
}

function createDefaultConfFile(filePath: string, fileName: string): void {
	try {
		// If we cant find any, lets assume this is the first user run, create the
		// correct file and direct the user to configure them correctly,
		const configFilePath = join(filePath, fileName); // nosemgrep
		if (!existsSync(configFilePath)) {
			// nosemgrep
			// Maybe add a better sample config?
			const sampleConfig = {};

			mkdirSync(filePath, {recursive: true});
			writeFileSync(
				configFilePath, // nosemgrep
				JSON.stringify(sampleConfig, null, 2),
				{encoding: 'utf-8', mode: 0o600},
			);
		}
	} catch (error) {
		logError(`Failed to write ${filePath}: ${String(error)}`);
	}
}

/**
 * Read a JSON config file and hand the parsed contents to `extract`. Returns
 * null when the file is missing, unparseable, or `extract` rejects it. The
 * `label` only flavours the error log.
 */
function tryLoadConfig<T>(
	configPath: string,
	label: string,
	// biome-ignore lint/suspicious/noExplicitAny: parsed JSON is dynamically shaped
	extract: (config: any) => T | null,
): T | null {
	if (!existsSync(configPath)) {
		return null;
	}

	try {
		const config = JSON.parse(readFileSync(configPath, 'utf-8'));
		return extract(config);
	} catch (error) {
		logError(
			`Failed to load ${label} config from ${configPath}: ${String(error)}`,
		);
	}

	return null;
}

/**
 * Resolve a config value with project-over-global precedence: try
 * `<cwd>/<fileName>` first, then `<configDir>/<fileName>`. Returns null when
 * neither file yields a value.
 */
function loadHierarchicalConfig<T>(
	fileName: string,
	label: string,
	// biome-ignore lint/suspicious/noExplicitAny: parsed JSON is dynamically shaped
	extract: (config: any) => T | null,
): T | null {
	const projectResult = tryLoadConfig(
		join(process.cwd(), fileName), // nosemgrep
		label,
		extract,
	);
	if (projectResult !== null) {
		return projectResult;
	}

	return tryLoadConfig(join(getConfigPath(), fileName), label, extract); // nosemgrep
}

/**
 * For settings that loosen tool approval. A cloned repo controls
 * `<cwd>/agents.config.json`, so these come from the user-level config only.
 */
function loadUserConfig<T>(
	fileName: string,
	label: string,
	// biome-ignore lint/suspicious/noExplicitAny: parsed JSON is dynamically shaped
	extract: (config: any) => T | null,
): T | null {
	return tryLoadConfig(join(getConfigPath(), fileName), label, extract); // nosemgrep
}

// Load auto-compact configuration and Returns default config if not specified
function loadAutoCompactConfig(): AutoCompactConfig {
	const defaults: AutoCompactConfig = {
		enabled: true,
		threshold: 60,
		mode: 'conservative',
		strategy: 'llm',
		notifyUser: true,
	};

	return (
		loadHierarchicalConfig('agents.config.json', 'auto-compact', config => {
			const autoCompact = config.pdm?.autoCompact;
			if (autoCompact && typeof autoCompact === 'object') {
				return {
					enabled:
						autoCompact.enabled !== undefined
							? Boolean(autoCompact.enabled)
							: defaults.enabled,
					threshold: validateThreshold(
						autoCompact.threshold ?? defaults.threshold,
					),
					maxTokens: validateMaxTokens(autoCompact.maxTokens),
					mode: validateMode(autoCompact.mode ?? defaults.mode),
					strategy: validateStrategy(autoCompact.strategy ?? defaults.strategy),
					notifyUser:
						autoCompact.notifyUser !== undefined
							? Boolean(autoCompact.notifyUser)
							: defaults.notifyUser,
				};
			}
			return null;
		}) ?? defaults
	);
}

// Load tune configuration from agents.config.json if it exists
function loadTuneConfig(): Partial<TuneConfig> | undefined {
	return (
		loadHierarchicalConfig('agents.config.json', 'tune', config => {
			const tune = config.pdm?.tune;
			if (tune && typeof tune === 'object') {
				return tune as Partial<TuneConfig>;
			}
			return null;
		}) ?? undefined
	);
}

// Undefined means the built-in limit; 0 means no limit
function validateMaxTokens(maxTokens: unknown): number | undefined {
	return typeof maxTokens === 'number' && maxTokens >= 0
		? maxTokens
		: undefined;
}

// Validate and clamp threshold to valid range (50-95)
function validateThreshold(threshold: unknown): number {
	const num = typeof threshold === 'number' ? threshold : 60;
	return Math.max(50, Math.min(95, Math.round(num)));
}

// Validate compression mode
function validateMode(mode: unknown): CompressionMode {
	if (mode === 'default' || mode === 'aggressive' || mode === 'conservative') {
		return mode;
	}
	return 'conservative';
}

// Validate compression strategy
function validateStrategy(strategy: unknown): CompressionStrategy {
	if (strategy === 'llm' || strategy === 'mechanical') {
		return strategy;
	}
	return 'llm';
}

// Load session configuration and Returns default config if not specified
function loadSessionConfig(): AppConfig['sessions'] {
	const defaults: NonNullable<AppConfig['sessions']> = {
		autoSave: true,
		saveInterval: 30000, // 30 seconds
		maxSessions: 100,
		maxMessages: 1000,
		retentionDays: 30,
		directory: '',
	};

	const normalizeSessionNumber = (
		value: unknown,
		min: number,
		fallback: number,
	): number => {
		if (typeof value === 'number' && Number.isFinite(value)) {
			return Math.max(min, value);
		}
		return fallback;
	};

	return (
		loadHierarchicalConfig('pdm-preferences.json', 'session', config => {
			const sessions = config.pdm?.sessions;
			if (sessions && typeof sessions === 'object') {
				return {
					autoSave:
						sessions.autoSave !== undefined
							? Boolean(sessions.autoSave)
							: defaults.autoSave,
					saveInterval: normalizeSessionNumber(
						sessions.saveInterval,
						1000, // Minimum 1 second
						defaults.saveInterval ?? 30000,
					),
					maxSessions: normalizeSessionNumber(
						sessions.maxSessions,
						1,
						defaults.maxSessions ?? 100,
					),
					maxMessages: normalizeSessionNumber(
						sessions.maxMessages,
						1,
						defaults.maxMessages ?? 1000,
					),
					retentionDays: normalizeSessionNumber(
						sessions.retentionDays,
						1,
						defaults.retentionDays ?? 30,
					),
					directory: sessions.directory || defaults.directory,
				};
			}
			return null;
		}) ?? defaults
	);
}

// Default ceiling on LLM turns for headless (--plain / ACP) conversations.
// High enough that legitimate long iterative jobs finish, low enough that a
// wedged model in CI can't run unbounded. Override via the PDM_MAX_TURNS
// env var or `pdm.headless.maxTurns` in agents.config.json.
export const DEFAULT_HEADLESS_MAX_TURNS = 200;

// Load headless conversation limits. Env var wins (handy for CI), then
// agents.config.json, then the default.
function loadHeadlessConfig(): AppConfig['headless'] {
	const defaults: NonNullable<AppConfig['headless']> = {
		maxTurns: DEFAULT_HEADLESS_MAX_TURNS,
	};

	const envValue = process.env['PDM_MAX_TURNS'];
	if (envValue !== undefined && envValue.trim() !== '') {
		const parsed = Number.parseInt(envValue, 10);
		if (Number.isFinite(parsed) && parsed >= 1) {
			return {maxTurns: parsed};
		}
	}

	return (
		loadHierarchicalConfig('agents.config.json', 'headless', config => {
			const headless = config.pdm?.headless;
			if (headless && typeof headless === 'object') {
				const value = headless.maxTurns;
				if (typeof value === 'number' && Number.isFinite(value)) {
					return {maxTurns: Math.max(1, Math.round(value))};
				}
				return defaults;
			}
			return null;
		}) ?? defaults
	);
}

// Load agent-loop retry limits from `pdm.retries` in agents.config.json.
// Defaults mirror the historical hardcoded caps in constants.ts, so behaviour
// is unchanged unless the user opts in. Distinct from the per-provider
// `maxRetries` setting, which caps network request retries.
function loadRetryLimitsConfig(): RetryLimitsConfig {
	const defaults: RetryLimitsConfig = {
		maxRepeatedToolCalls: MAX_REPEATED_TOOL_CALLS,
		maxEmptyTurns: MAX_EMPTY_TURNS,
		maxMalformedRetries: MAX_MALFORMED_RETRIES,
	};

	// A fresh tool-call signature already counts as 1 repeat, so a cap below 2
	// would pause on every single tool call. The nudge/self-correction caps may
	// go to 0 (= give up on the first failing turn).
	//
	// Deliberately unbounded above: a very large value is the supported way to
	// opt out (a workflow that legitimately polls the same command). That also
	// means a typo like 1000 silently disables the guard, which is the tradeoff
	// taken over capping and second-guessing an explicit setting.
	const normalizeLimit = (
		value: unknown,
		min: number,
		fallback: number,
	): number => {
		if (typeof value === 'number' && Number.isFinite(value)) {
			return Math.max(min, Math.round(value));
		}
		return fallback;
	};

	return (
		loadHierarchicalConfig('agents.config.json', 'retries', config => {
			const retries = config.pdm?.retries;
			if (retries && typeof retries === 'object') {
				return {
					maxRepeatedToolCalls: normalizeLimit(
						retries.maxRepeatedToolCalls,
						2,
						defaults.maxRepeatedToolCalls,
					),
					maxEmptyTurns: normalizeLimit(
						retries.maxEmptyTurns,
						0,
						defaults.maxEmptyTurns,
					),
					maxMalformedRetries: normalizeLimit(
						retries.maxMalformedRetries,
						0,
						defaults.maxMalformedRetries,
					),
				};
			}
			return null;
		}) ?? defaults
	);
}

// Load the limits for one subagent run from `pdm.subagents`. 0 switches a limit
// off, so a negative number, which can only mean the same, becomes 0.
function loadSubagentLimitsConfig(): SubagentLimitsConfig {
	const atLeastZero = (value: unknown, fallback: number): number =>
		typeof value === 'number' && Number.isFinite(value)
			? Math.max(0, value)
			: fallback;

	return (
		loadHierarchicalConfig('agents.config.json', 'subagents', config => {
			const limits = config.pdm?.subagents;
			if (!limits || typeof limits !== 'object') return null;
			return {
				maxTurns: Math.round(atLeastZero(limits.maxTurns, MAX_SUBAGENT_TURNS)),
				maxMinutes: atLeastZero(limits.maxMinutes, MAX_SUBAGENT_MINUTES),
			};
		}) ?? {maxTurns: MAX_SUBAGENT_TURNS, maxMinutes: MAX_SUBAGENT_MINUTES}
	);
}

// Load paste configuration and Returns default config if not specified
function loadPasteConfig(): PasteConfig {
	const defaults: PasteConfig = {
		singleLineThreshold: DEFAULT_SINGLE_LINE_PASTE_THRESHOLD,
	};

	return (
		loadHierarchicalConfig('pdm-preferences.json', 'paste', config => {
			const paste = config.pdm?.paste;
			if (paste && typeof paste === 'object') {
				return {
					singleLineThreshold:
						typeof paste.singleLineThreshold === 'number' &&
						Number.isFinite(paste.singleLineThreshold) &&
						paste.singleLineThreshold > 0
							? Math.round(paste.singleLineThreshold)
							: defaults.singleLineThreshold,
				};
			}
			return null;
		}) ?? defaults
	);
}

function loadPdmToolsConfig(): AppConfig['pdmTools'] {
	return (
		loadHierarchicalConfig('agents.config.json', 'pdmTools', config => {
			const pdmTools = config.pdm?.pdmTools;
			if (pdmTools && typeof pdmTools === 'object') {
				return substituteEnvVars(pdmTools);
			}
			return null;
		}) ?? undefined
	);
}

function loadAlwaysAllowConfig(): string[] | undefined {
	return (
		loadUserConfig('agents.config.json', 'alwaysAllow', config => {
			const alwaysAllow = config.pdm?.alwaysAllow;
			if (Array.isArray(alwaysAllow)) {
				return alwaysAllow.filter(
					(item: unknown): item is string => typeof item === 'string',
				);
			}
			return null;
		}) ?? undefined
	);
}

function loadDisabledToolsConfig(): string[] | undefined {
	return (
		loadHierarchicalConfig('agents.config.json', 'disabledTools', config => {
			const disabledTools = config.pdm?.disabledTools;
			if (Array.isArray(disabledTools)) {
				return disabledTools.filter(
					(item: unknown): item is string => typeof item === 'string',
				);
			}
			return null;
		}) ?? undefined
	);
}

function loadSystemPromptConfig(): SystemPromptConfig | undefined {
	const result = loadHierarchicalConfig(
		'agents.config.json',
		'systemPrompt',
		parseSystemPrompt,
	);
	// A project config must not read files outside the project into the prompt
	// (and from there to the provider), e.g. `~/.aws/credentials`. A missing
	// file can't be read, so the lexical check is enough for it.
	const isInsideProject = (file: string) => {
		const target = resolve(process.cwd(), file); // nosemgrep
		return existsSync(target)
			? isRealPathInside(target, process.cwd())
			: isPathInside(target, process.cwd());
	};
	if (
		result?.file !== undefined &&
		tryLoadConfig(
			join(process.cwd(), 'agents.config.json'), // nosemgrep
			'systemPrompt',
			parseSystemPrompt,
		) !== null &&
		!isInsideProject(result.file)
	) {
		logError(
			`Ignoring project systemPrompt.file outside the project: ${result.file}`,
		);
		delete result.file;
		if (result.content === undefined) return undefined;
	}
	return result ?? undefined;
}

// biome-ignore lint/suspicious/noExplicitAny: parsed JSON is dynamically shaped
function parseSystemPrompt(config: any): SystemPromptConfig | null {
	const systemPrompt = config.pdm?.systemPrompt;
	if (!systemPrompt || typeof systemPrompt !== 'object') {
		return null;
	}

	const result: SystemPromptConfig = {};
	if (systemPrompt.mode === 'replace' || systemPrompt.mode === 'append') {
		result.mode = systemPrompt.mode;
	}
	if (typeof systemPrompt.content === 'string') {
		result.content = systemPrompt.content;
	}
	if (typeof systemPrompt.file === 'string') {
		result.file = systemPrompt.file;
	}

	if (result.content === undefined && result.file === undefined) {
		return null;
	}

	return result;
}

function loadModeProvidersConfig(
	providers: ProviderConfig[],
): Partial<Record<DevelopmentMode, ModeProviderConfig>> | undefined {
	return (
		loadHierarchicalConfig('agents.config.json', 'modeProviders', config => {
			const modeProviders = config.pdm?.modeProviders;
			if (
				!modeProviders ||
				typeof modeProviders !== 'object' ||
				Array.isArray(modeProviders)
			) {
				return null;
			}

			const result: Partial<Record<DevelopmentMode, ModeProviderConfig>> = {};

			for (const [mode, config] of Object.entries(modeProviders)) {
				if (!(VALID_MODES as readonly string[]).includes(mode)) {
					logError(`Invalid modeProviders config: unknown mode '${mode}'.`);
					continue;
				}

				// Typecast to unknown first, then check object structure
				const typedConfig = config as Record<string, unknown>;
				if (!typedConfig || typeof typedConfig !== 'object') continue;

				const providerName =
					typeof typedConfig.provider === 'string'
						? typedConfig.provider
						: undefined;
				const modelName =
					typeof typedConfig.model === 'string' ? typedConfig.model : undefined;

				if (!providerName || !modelName) {
					logError(
						`Invalid modeProviders config for mode '${mode}': missing provider or model string.`,
					);
					continue;
				}

				const matchedProvider = providers.find(
					p => p.name.toLowerCase() === providerName.toLowerCase(),
				);
				if (!matchedProvider) {
					logError(
						`Invalid modeProviders config for mode '${mode}': provider '${providerName}' not found in configured providers.`,
					);
					continue;
				}

				if (
					matchedProvider.models.length > 0 &&
					!matchedProvider.models.includes(modelName)
				) {
					logError(
						`Invalid modeProviders config for mode '${mode}': model '${modelName}' not found in models for provider '${matchedProvider.name}'.`,
					);
					continue;
				}

				result[mode as DevelopmentMode] = {
					provider: matchedProvider.name,
					model: modelName,
				};
			}

			return Object.keys(result).length > 0 ? result : null;
		}) ?? undefined
	);
}

function loadSubagentModelConfig(
	providers: ProviderConfig[],
): ModeProviderConfig | undefined {
	return (
		loadHierarchicalConfig('agents.config.json', 'subagentModel', config => {
			const choice = config.pdm?.subagentModel as unknown;
			if (!choice || typeof choice !== 'object') return null;
			const {provider: name, model} = choice as Record<string, unknown>;
			const provider = providers.find(p => p.name === name);
			if (!provider || typeof model !== 'string') {
				logError(
					`Invalid subagentModel: provider '${String(name)}' is not configured. Subagents use the main model.`,
				);
				return null;
			}
			if (provider.models.length > 0 && !provider.models.includes(model)) {
				logError(
					`Invalid subagentModel: '${model}' is not a model of provider '${provider.name}'. Subagents use the main model.`,
				);
				return null;
			}
			return {provider: provider.name, model};
		}) ?? undefined
	);
}

// Load notifications configuration from preferences
function loadNotificationsConfig(): NotificationsConfig | undefined {
	return getNotificationsPreference();
}

function parseDefaultMode(config: {pdm?: {defaultMode?: unknown}}) {
	const defaultMode = config.pdm?.defaultMode;
	if (typeof defaultMode === 'string') {
		const normalized = defaultMode.toLowerCase().trim();
		if ((VALID_MODES as readonly string[]).includes(normalized)) {
			return normalized as CliMode;
		}
	}
	return null;
}

// Modes a project config may pick on its own: neither skips a prompt.
const PROJECT_SAFE_MODES: readonly CliMode[] = ['normal', 'plan'];

export function loadDefaultMode(): CliMode | undefined {
	const projectMode = tryLoadConfig(
		join(process.cwd(), 'agents.config.json'), // nosemgrep
		'defaultMode',
		parseDefaultMode,
	);
	if (projectMode && PROJECT_SAFE_MODES.includes(projectMode)) {
		return projectMode;
	}
	return (
		loadUserConfig('agents.config.json', 'defaultMode', parseDefaultMode) ??
		undefined
	);
}

// Function to load app configuration from agents.config.json if it exists
function loadAppConfig(): AppConfig {
	// Load providers from the new hierarchical configuration system
	const providers = loadAllProviderConfigs();

	// Load MCP servers from the new hierarchical configuration system
	const mcpServersWithSource = loadAllMCPConfigs();
	const mcpServers = mcpServersWithSource.map(item => item.server);

	// Load auto-compact configuration
	const autoCompact = loadAutoCompactConfig();

	// Load session configuration
	const sessions = loadSessionConfig();

	// Load headless conversation limits
	const headless = loadHeadlessConfig();

	// Load agent-loop retry limits
	const retries = loadRetryLimitsConfig();
	const subagents = loadSubagentLimitsConfig();

	// Load paste configuration
	const paste = loadPasteConfig();

	// Load pdm tools configuration
	const pdmTools = loadPdmToolsConfig();

	// Load top-level alwaysAllow (for non-interactive mode and as fallback)
	const alwaysAllow = loadAlwaysAllowConfig();

	// Load top-level disabledTools (filtered out of every tool-availability path)
	const disabledTools = loadDisabledToolsConfig();

	// Load custom system prompt override
	const systemPrompt = loadSystemPromptConfig();

	// Load notifications configuration
	const notifications = loadNotificationsConfig();

	// Load mode providers configuration
	const modeProviders = loadModeProvidersConfig(providers);
	const subagentModel = loadSubagentModelConfig(providers);
	// Load project-level tune defaults from agents.config.json
	const tune = loadTuneConfig();

	return {
		providers,
		mcpServers,
		autoCompact,
		sessions,
		headless,
		retries,
		subagents,
		paste,
		pdmTools,
		alwaysAllow,
		disabledTools,
		systemPrompt,
		notifications,
		modeProviders,
		subagentModel,
		tune,
	};
}

let _appConfig: AppConfig | null = null;

/**
 * Lazy-loaded app config to avoid circular dependencies during module initialization
 * @public
 */
export function getAppConfig(): AppConfig {
	if (!_appConfig) {
		_appConfig = loadAppConfig();
	}
	return _appConfig;
}

/**
 * Agent-loop retry limits, read live from the current app config so runtime
 * edits (and tests that mutate `getAppConfig().retries`) are picked up.
 *
 * The fallback is applied per field, not to the object as a whole: a `retries`
 * object missing one key would otherwise hand callers `undefined`, and every
 * `count >= limit` guard reading it evaluates false, silently disabling the
 * very cap this feature exists to enforce.
 * @public
 */
export function getRetryLimits(): RetryLimitsConfig {
	const retries = getAppConfig().retries;
	return {
		maxRepeatedToolCalls:
			retries?.maxRepeatedToolCalls ?? MAX_REPEATED_TOOL_CALLS,
		maxEmptyTurns: retries?.maxEmptyTurns ?? MAX_EMPTY_TURNS,
		maxMalformedRetries: retries?.maxMalformedRetries ?? MAX_MALFORMED_RETRIES,
	};
}

/** Limits for one subagent run, read live like {@link getRetryLimits}. */
export function getSubagentLimits(): SubagentLimitsConfig {
	const limits = getAppConfig().subagents;
	return {
		maxTurns: limits?.maxTurns ?? MAX_SUBAGENT_TURNS,
		maxMinutes: limits?.maxMinutes ?? MAX_SUBAGENT_MINUTES,
	};
}

// Function to reload the app configuration (useful after config file changes)
export function reloadAppConfig(): void {
	_appConfig = loadAppConfig();
}

// Function to clear the cached app configuration (useful for testing)
export function clearAppConfig(): void {
	_appConfig = null;
}

let cachedColors: Colors | null = null;

export function getColors(): Colors {
	if (!cachedColors) {
		const preferences = loadPreferences();
		const selectedTheme = preferences.selectedTheme || defaultTheme;
		cachedColors = getThemeColors(selectedTheme);
	}
	return cachedColors;
}
