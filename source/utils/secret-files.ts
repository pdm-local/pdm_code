/**
 * Files that usually hold keys or passwords. Reading one puts its content
 * into the conversation, and from there to the model's provider.
 */

import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {getSafeSessionCwd} from '@/services/session-cwd';

const SECRET_NAMES = new Set([
	'credentials.json',
	'credentials',
	'auth.json',
	'.npmrc',
	'.netrc',
	'_netrc',
	'.pypirc',
	'.pgpass',
	'.git-credentials',
]);
const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws']);
const TEMPLATE_ENV = /^\.env\.(example|sample|template|dist)$/;
const PRIVATE_KEY =
	/^id_(rsa|dsa|ecdsa|ed25519)$|\.(pem|key|p12|pfx|jks|kdbx)$/;

/** Whether a path, by its name alone, usually holds secrets. */
export function isSecretPath(path: string): boolean {
	const parts = path.toLowerCase().split(/[\\/]+/);
	const name = parts.at(-1) ?? '';
	if (TEMPLATE_ENV.test(name)) return false;
	return (
		/^\.env(\..*)?$/.test(name) ||
		SECRET_NAMES.has(name) ||
		PRIVATE_KEY.test(name) ||
		parts.some(part => SECRET_DIRS.has(part))
	);
}

/** Like isSecretPath, and also follows links: `notes.txt -> .env`. */
export function isSecretFile(path: string): boolean {
	if (isSecretPath(path)) return true;
	try {
		return isSecretPath(realpathSync(resolve(getSafeSessionCwd(), path)));
	} catch {
		return false; // A missing file has nothing to protect.
	}
}

/**
 * Approval policy for tools that return a file's content: a secret file asks
 * first in every mode except yolo, and a headless run, with nobody to ask,
 * refuses it.
 */
export function approveSecretRead(args: unknown): boolean {
	const {path, metadata_only: metadataOnly} = (args ?? {}) as {
		path?: unknown;
		metadata_only?: unknown;
	};
	return (
		typeof path === 'string' && metadataOnly !== true && isSecretFile(path)
	);
}
