/**
 * Environment for commands the model runs. PDM Code's own settings and the
 * variables that hold provider keys stay out, so a command such as `env`
 * cannot put them into the conversation. Everything else is passed on, for
 * tools such as `gh` that need their own.
 */

const keyVariables = new Set<string>();

/** Remember a variable that a provider setting reads its key from. */
export function markKeyVariable(name: string): void {
	keyVariables.add(name.toUpperCase());
}

export function childEnv(): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(process.env).filter(([name]) => {
			const upper = name.toUpperCase();
			return !upper.startsWith('PDM_') && !keyVariables.has(upper);
		}),
	);
}
