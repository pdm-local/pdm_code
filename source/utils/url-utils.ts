const LOCAL_HOSTNAMES = new Set([
	'localhost',
	'127.0.0.1',
	'0.0.0.0',
	'[::1]',
	'::1',
]);

/**
 * True for an IPv4 address in a private or self-hosted range: 10/8,
 * 172.16/12, 192.168/16, link-local 169.254/16, and 100.64/10, the range
 * mesh VPNs hand out. No hosted model API lives there.
 */
function isPrivateIPv4(host: string): boolean {
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (!match) return false;
	const a = Number(match[1]);
	const b = Number(match[2]);
	return (
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 169 && b === 254) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

/** IPv6 unique-local (fc00::/7) or link-local (fe80::/10), brackets allowed. */
function isPrivateIPv6(host: string): boolean {
	const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
	return /^f[cd][0-9a-f]{0,2}:/.test(bare) || /^fe[89ab][0-9a-f]?:/.test(bare);
}

/**
 * Check if a URL points to a server the user runs themselves: this machine
 * (localhost, 127.0.0.1, 0.0.0.0, ::1) or one on their own network by
 * address (private IPv4 ranges, the mesh VPN range 100.64/10, IPv6
 * unique-local and link-local) or by name (`.local`, `.ts.net`). Such a server gets
 * the long local timeout, needs no API key, and is probed by the wizard and
 * /doctor. A model on a GPU box down the hall is as slow to load and as free
 * as one on localhost.
 */
export function isLocalURL(url: string): boolean {
	try {
		const parsed = new URL(url);
		if (parsed.hostname) {
			const host = parsed.hostname.toLowerCase();
			return (
				LOCAL_HOSTNAMES.has(host) ||
				isPrivateIPv4(host) ||
				isPrivateIPv6(host) ||
				host.endsWith('.local') ||
				host.endsWith('.ts.net')
			);
		}
	} catch {
		// Fall through to string matching
	}
	// Fallback for malformed URLs or empty hostname: check the raw string
	return (
		url.includes('localhost') ||
		url.includes('127.0.0.1') ||
		url.includes('0.0.0.0') ||
		url.includes('::1')
	);
}
