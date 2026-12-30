const WHOLE_TREE_TARGETS = /^(\/|~|\$HOME|\$\{HOME\})\/*(\*|\.)?$/;

/**
 * Whether a command deletes the whole disk or home folder with `rm`, in any
 * spelling of its options. This is a safety net against a model's mistake, not
 * a wall: a shell has endless ways to write the same thing.
 */
export function deletesWholeTree(command: string): boolean {
	return command
		.replace(/["'\\]/g, '')
		.split(/[;&|\n()`]+/)
		.some(part => {
			const words = part.trim().split(/\s+/);
			const rm = words.findIndex(word => /^(.*\/)?rm$/i.test(word));
			if (rm === -1) return false;
			const args = words.slice(rm + 1);
			const recursive = args.some(
				word => word === '--recursive' || /^-[a-z]*r[a-z]*$/i.test(word),
			);
			return recursive && args.some(word => WHOLE_TREE_TARGETS.test(word));
		});
}
