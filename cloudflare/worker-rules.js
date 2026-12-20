// What a visitor sends that MailCheap reads as the proxy's word: who they are (x-forwarded-for, x-real-ip, the rate
// limits' key in lib/rate-limit.js), which host they asked for, where they are (x-vercel-ip-country, lib/countries.js),
// and the headers Next.js and Vercel pass between their own parts. Dropped from every request, then set from what
// Cloudflare saw, so none of them can be forged.
const SPOOFABLE = /^(x-forwarded-.*|forwarded|x-real-ip|x-vercel-.*|x-now-.*|x-middleware-.*|x-nextjs-.*|x-invoke-.*|x-matched-path)$/i;

const COUNTRY_CODE = /^[A-Z]{2}$/;

// Cloudflare's codes that aren't a country: unknown and Tor.
const NOT_COUNTRIES = new Set(["XX", "T1"]);

export function forwardedHeaders(headers, { ip, country, host }) {
	const result = new Headers();
	for (const [name, value] of headers) if (!SPOOFABLE.test(name)) result.append(name, value);
	if (ip) {
		result.set("x-forwarded-for", ip);
		result.set("x-real-ip", ip);
	}
	result.set("x-forwarded-host", host);
	result.set("x-forwarded-proto", "https");
	const code = String(country ?? "").toUpperCase();
	if (COUNTRY_CODE.test(code) && !NOT_COUNTRIES.has(code)) result.set("x-vercel-ip-country", code);
	return result;
}

// The container's settings: every text variable and secret of the Worker, and none of its bindings.
export function containerEnv(env) {
	return Object.fromEntries(Object.entries(env).filter(([, value]) => typeof value === "string"));
}

// A short fingerprint of those settings, kept as the container's label, so a container started with older ones is
// replaced instead of running on with them.
export async function settingsHash(settings) {
	const text = JSON.stringify(Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// However the path is spelled: Next.js decodes it, and takes //api/cron/ as /api/cron/.
export function isCronPath(pathname) {
	let path = pathname;
	try {
		path = decodeURIComponent(pathname);
	} catch {
		// Next.js can't decode it either, and answers 400.
	}
	return path.replace(/\/{2,}/g, "/").toLowerCase().startsWith("/api/cron");
}
