import {markKeyVariable} from '@/utils/child-env';
import {logError} from '@/utils/message-queue';

// Expand environment variable references in a string
function expandEnvVar(str: string, isKey: boolean): string {
	if (typeof str !== 'string') {
		return str;
	}

	const regex = /\$\{([A-Z_][A-Z0-9_]*)(?::-(.*?))?\}|\$([A-Z_][A-Z0-9_]*)/g;

	return str.replace(
		regex,
		(
			_match: string,
			bracedVarName: string | undefined,
			defaultValue: string | undefined,
			unbracedVarName: string | undefined,
		) => {
			const varName = bracedVarName || unbracedVarName;
			if (!varName) return '';
			if (isKey) markKeyVariable(varName);

			const envValue = process.env[varName];

			if (envValue !== undefined) {
				return envValue;
			}

			if (defaultValue !== undefined) {
				return defaultValue;
			}

			logError(
				`Environment variable ${varName} not found in config, using empty string`,
			);

			return '';
		},
	);
}

// Recursively substitute environment variables in objects, arrays, and strings
export function substituteEnvVars<T>(value: T, name?: string): T {
	if (value === null || value === undefined) {
		return value;
	}

	if (typeof value === 'string') {
		return expandEnvVar(value, name === 'apiKey') as T;
	}

	if (Array.isArray(value)) {
		return value.map((item: unknown) => substituteEnvVars(item)) as T;
	}

	if (typeof value === 'object') {
		const result: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value)) {
			result[key] = substituteEnvVars(val, key);
		}

		return result as T;
	}

	return value;
}
