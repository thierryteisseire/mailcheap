import { DurableObject } from "cloudflare:workers";
import { containerEnv, forwardedHeaders, isCronPath, settingsHash } from "./worker-rules.js";

// MailCheap on Cloudflare: this Worker takes every request on the app's domains and hands it to one container running
// `next start` (Dockerfile). The container has no address of its own, so this is the only way in.

const PORT = 8080;
const INSTANCE_TYPE = "standard-1";
// A send's batches come a few seconds apart, and each would otherwise wait for a cold start.
const INACTIVITY_TIMEOUT_MS = 15 * 60_000;
const START_TIMEOUT_MS = 90_000;
// A job cut short is retried by QStash, but one that finishes doesn't have to be.
const STOP_GRACE_MS = 30_000;
const SIGTERM = 15;

// Vercel Cron's schedule elsewhere (README). These routes only answer the Worker's own scheduled runs, never the web.
const CRONS = {
	"0 * * * *": "/api/cron/hourly",
	"30 6 * * *": "/api/cron/postmaster",
	"15 */6 * * *": "/api/cron/list-hygiene",
};

function unavailable(message) {
	return new Response(message, { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } });
}

function wait(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MailCheapContainer extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		// A deploy restarts this object, not its container, which then needs its timeout again.
		if (ctx.container?.running) ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
	}

	async fetch(request) {
		try {
			await this.ensureStarted();
		} catch (error) {
			console.error("[cloudflare] MailCheap didn't start:", error?.message ?? error);
			return unavailable("MailCheap is starting. Try again in a minute.");
		}
		const url = new URL(request.url);
		url.protocol = "http:";
		url.port = "";
		// The URL keeps the visitor's host, so the Host header does too: proxy.js routes newsletters' own domains by it.
		// Redirects go back to the browser, never followed here.
		try {
			return await this.ctx.container.getTcpPort(PORT).fetch(new Request(url, request), { redirect: "manual" });
		} catch (error) {
			console.error("[cloudflare] The container didn't answer:", error?.message ?? error);
			return unavailable("MailCheap is restarting. Try again in a minute.");
		}
	}

	// One start at a time, which every request waits for, stopping an outdated container first. A finished start counts
	// until its container stops.
	ensureStarted() {
		if (this.ready && (this.starting || this.ctx.container.running)) return this.ready;
		const ready = this.start();
		this.ready = ready;
		this.starting = true;
		ready.then(
			() => {
				if (this.ready === ready) this.starting = false;
			},
			() => {
				if (this.ready !== ready) return;
				this.ready = null;
				this.starting = false;
			}
		);
		return ready;
	}

	async start() {
		const container = this.ctx.container;
		const image = container.images.base;
		const settings = containerEnv(this.env);
		const hash = await settingsHash(settings);
		if (container.running) {
			const info = await container.inspect();
			const isCurrent = info?.labels?.settings === hash && (!info.image || info.image === image);
			if (info && !isCurrent) await this.stop();
		}
		if (!container.running) {
			container.start({ image, instance: INSTANCE_TYPE, enableInternet: true, env: settings, labels: { settings: hash } });
		}
		this.observeExit();
		await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
		await this.waitForPort();
	}

	// Any answer means the server is up: /api/health answers 503 with what's missing, which the logs then show. On
	// localhost, which proxy.js takes for the app's own host, so it never looks the host up in the database.
	async waitForPort() {
		const port = this.ctx.container.getTcpPort(PORT);
		const deadline = Date.now() + START_TIMEOUT_MS;
		while (Date.now() < deadline) {
			try {
				const response = await port.fetch("http://localhost/api/health", { signal: AbortSignal.timeout(2000) });
				const body = await response.text();
				if (!response.ok) console.error(`[cloudflare] /api/health answered ${response.status}: ${body.slice(0, 500)}`);
				return;
			} catch {
				await wait(500);
			}
		}
		throw new Error(`nothing answered on port ${PORT} within ${START_TIMEOUT_MS / 1000} seconds`);
	}

	// A deploy restarts this object but leaves its container running: one with an older image or settings is replaced.
	async stop() {
		const container = this.ctx.container;
		const exited = container.monitor().catch(() => {});
		container.signal(SIGTERM);
		await Promise.race([exited, wait(STOP_GRACE_MS)]);
		if (container.running) await container.destroy("replaced by a new image or new settings");
	}

	observeExit() {
		if (this.monitoring) return;
		this.monitoring = this.ctx.container
			.monitor()
			.catch((error) => console.error("[cloudflare] The container stopped:", error?.message ?? error))
			.finally(() => {
				this.monitoring = null;
			});
		this.ctx.waitUntil(this.monitoring);
	}
}

// One container for the whole app: rate limits and the database pool stay in one place. Its object stays where it was
// first created, so another CONTAINER_LOCATION names another one, created there.
function getApp(env) {
	const location = env.CONTAINER_LOCATION || null;
	const id = env.MAILCHEAP.idFromName(location ? `app-${location}` : "app");
	return env.MAILCHEAP.get(id, location ? { locationHint: location } : undefined);
}

const worker = {
	async fetch(request, env) {
		const url = new URL(request.url);
		// Cloudflare also proxies ports like 8080 and 8443: only 80, redirected, and 443 reach MailCheap.
		if (url.port) return new Response("Not found", { status: 404 });
		if (url.protocol === "http:") {
			url.protocol = "https:";
			return Response.redirect(url.toString(), 308);
		}
		if (isCronPath(url.pathname)) return new Response("Not found", { status: 404 });
		const headers = forwardedHeaders(request.headers, {
			ip: request.headers.get("cf-connecting-ip"),
			country: request.cf?.country,
			host: url.host,
		});
		return getApp(env).fetch(new Request(request, { headers }));
	},

	async scheduled(controller, env) {
		const path = CRONS[controller.cron];
		if (!path) throw new Error(`No route for the schedule "${controller.cron}"`);
		if (!env.APP_URL || !env.CRON_SECRET) throw new Error("APP_URL and CRON_SECRET have to be set for scheduled runs");
		const appUrl = new URL(env.APP_URL);
		const headers = forwardedHeaders(new Headers({ authorization: `Bearer ${env.CRON_SECRET}` }), { host: appUrl.host });
		const response = await getApp(env).fetch(new Request(new URL(path, appUrl), { headers }));
		const body = await response.text();
		if (!response.ok) throw new Error(`${path} answered ${response.status}: ${body.slice(0, 500)}`);
	},
};

export default worker;
