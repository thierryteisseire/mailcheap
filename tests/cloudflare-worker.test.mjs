import assert from "node:assert/strict";
import { test } from "node:test";
import { containerEnv, forwardedHeaders, isCronPath, settingsHash } from "../cloudflare/worker-rules.js";
import { readCountry } from "../lib/countries.js";
import { getClientIp } from "../lib/rate-limit.js";

const VISITOR = { ip: "203.0.113.7", country: "FR", host: "mailcheap.example.com" };

test("a visitor can't pass for another address, host or country", () => {
	const forged = new Headers({
		"x-forwarded-for": "198.51.100.1, 203.0.113.7",
		"x-real-ip": "198.51.100.1",
		"x-forwarded-host": "news.example.org",
		"x-forwarded-proto": "http",
		forwarded: "for=198.51.100.1",
		"x-vercel-ip-country": "US",
		"x-vercel-forwarded-for": "198.51.100.1",
		"x-middleware-subrequest": "proxy:proxy:proxy",
		"x-middleware-rewrite": "/admin",
		"x-nextjs-data": "1",
		"x-now-route-matches": "1",
		"x-invoke-path": "/admin",
		"x-matched-path": "/admin",
	});
	const headers = forwardedHeaders(forged, VISITOR);
	assert.equal(getClientIp(headers), "203.0.113.7", "the rate limits count Cloudflare's address for the visitor");
	assert.equal(headers.get("x-real-ip"), "203.0.113.7");
	assert.equal(headers.get("x-forwarded-host"), "mailcheap.example.com");
	assert.equal(headers.get("x-forwarded-proto"), "https");
	assert.equal(readCountry(headers), "FR");
	const dropped = ["forwarded", "x-vercel-forwarded-for", "x-middleware-subrequest", "x-middleware-rewrite", "x-nextjs-data", "x-now-route-matches", "x-invoke-path", "x-matched-path"];
	for (const name of dropped) assert.equal(headers.get(name), null, name);
});

test("the request's own headers go through", () => {
	const headers = forwardedHeaders(
		new Headers({ cookie: "session=abc", authorization: "Bearer key", "content-type": "application/json", "upstash-signature": "sig" }),
		VISITOR
	);
	assert.equal(headers.get("cookie"), "session=abc");
	assert.equal(headers.get("authorization"), "Bearer key");
	assert.equal(headers.get("content-type"), "application/json");
	assert.equal(headers.get("upstash-signature"), "sig");
});

test("without an address or a country Cloudflare knows, none is made up", () => {
	for (const country of [undefined, "XX", "T1", "ZZZ"]) {
		const headers = forwardedHeaders(new Headers({ "x-vercel-ip-country": "US", "x-forwarded-for": "198.51.100.1" }), { host: "mailcheap.example.com", country });
		assert.equal(readCountry(headers), null, String(country));
		assert.equal(getClientIp(headers), "unknown");
	}
});

test("the container gets the Worker's variables and secrets, not its bindings", () => {
	const env = containerEnv({ MONGODB_URI: "mongodb://example.com/mailcheap", SENDING_ENABLED: "true", MAILCHEAP: { get() {} } });
	assert.deepEqual(env, { MONGODB_URI: "mongodb://example.com/mailcheap", SENDING_ENABLED: "true" });
});

test("the settings' fingerprint changes with any of them, and only with them", async () => {
	const hash = await settingsHash({ A: "1", B: "2" });
	assert.match(hash, /^[0-9a-f]{32}$/);
	assert.equal(await settingsHash({ B: "2", A: "1" }), hash);
	assert.notEqual(await settingsHash({ A: "1", B: "3" }), hash);
	assert.notEqual(await settingsHash({ A: "1" }), hash);
});

test("the cron routes are closed to the web, however their path is spelled", () => {
	for (const path of ["/api/cron/hourly", "//api/cron/hourly", "/api//cron/postmaster", "/%61pi/cron/list-hygiene", "/API/Cron/hourly", "/api/cron"]) {
		assert.equal(isCronPath(path), true, path);
	}
	for (const path of ["/api/jobs/send-batch", "/api/webhooks/postshiba", "/", "/%E0%A4%A"]) assert.equal(isCronPath(path), false, path);
});
