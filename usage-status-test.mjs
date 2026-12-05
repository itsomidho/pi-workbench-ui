import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolvePiRoot } from './test-support.mjs';
const require = createRequire(resolvePiRoot() + '/package.json');
const jiti = require('jiti').createJiti(import.meta.url);
const { readQuota, quotaStatus, systemStatus, usageModel, fetchQuota, registerUsageStatus } = await jiti.import('./usage-status.ts');
const now = 1_800_000_000_000;
const payload = { rate_limit: { primary_window: { used_percent: 51, reset_at: (now + 3600000) / 1000 }, secondary_window: { used_percent: 0 } } };
const quota = readQuota(payload, now);
assert.equal(quotaStatus(quota, now), '5h: 51% used reset 1h 0m · 7d: 0% used');
assert.equal(quotaStatus(quota, now + 68000), 'quota: unavailable');
for (const value of [null, [], {}, { primary_window: { used_percent: NaN } }, { primary_window: { used_percent: -1 } }]) assert.equal(readQuota(value), undefined);
assert.equal(readQuota({ five_hour: { utilization: 12, resets_at: now } }, now).primary.resetAt, now);
const codex = { id: 'real-model', provider: 'openai-codex', api: 'openai-codex-responses', baseUrl: 'https://quota.example/backend-api/codex/' };
const other = { ...codex, provider: 'other', id: 'other-model' };
let branch = [], authCalls = 0;
const ctx = { hasUI: true, mode: 'tui', model: codex,
 sessionManager: { getBranch: () => branch, getHeader: () => ({ timestamp: new Date(now - 600000).toISOString() }) },
 modelRegistry: { find: (provider, id) => provider === codex.provider && id === codex.id ? codex : undefined,
 getProviderAuth: async () => { authCalls++; return { auth: { apiKey: 'test-opaque-key', headers: { 'X-Test': 'fixture' } } }; } },
 ui: { setStatus() {} },
};
const sys = systemStatus(undefined, ctx, now);
assert.match(sys.text, /CPU: —.*RAM: .*session: 10m/);
assert.ok(sys.cpu);
assert.match(systemStatus(sys.cpu, ctx, now).text, /RAM:/);
let requests = 0;
const response = async (url, options) => {
 requests++;
 assert.equal(String(url), 'https://quota.example/backend-api/wham/usage');
 assert.equal(options.redirect, 'error');
 assert.equal(options.headers.get('Authorization'), 'Bearer test-opaque-key');
 assert.equal(options.headers.get('X-Test'), 'fixture');
 assert.ok(options.signal);
 return { ok: true, json: async () => payload };
};
assert.ok(await fetchQuota(ctx, codex, new AbortController().signal, response));
assert.equal(requests, 1);
assert.equal(await fetchQuota(ctx, { ...codex, api: 'openai-responses' }, new AbortController().signal, response), undefined);
assert.equal(authCalls, 1, 'unsupported API never resolves credentials');
assert.equal(await fetchQuota(ctx, { ...codex, baseUrl: 'http://quota.example' }, new AbortController().signal, response), undefined);
assert.equal(requests, 1, 'never send credentials over HTTP');
assert.equal(await fetchQuota(ctx, codex, new AbortController().signal, async () => ({ ok: false })), undefined);
assert.equal(usageModel(ctx), codex);
ctx.model = { ...codex, provider: 'router' };
assert.equal(usageModel(ctx), undefined);
branch = [{ type: 'message', message: { role: 'assistant', provider: codex.provider, model: codex.id } }];
assert.equal(usageModel(ctx), codex);
assert.equal(usageModel(ctx, { provider: 'unknown', model: 'unknown' }), undefined);
ctx.model = codex;

// Deterministic fake clock/intervals and deferred network; no account requests.
const events = {}, statuses = [];
let clock = now, intervalCount = 0, cleared = 0, tick, enabled = true, fetches = [];
const fakeFetch = async (_ctx, model, signal) => new Promise(resolve => fetches.push({ model, signal, resolve }));
ctx.ui.setStatus = (key, text) => { assert.equal(key, 'workbench-system-usage'); statuses.push(text); };
registerUsageStatus({ on: (name, handler) => { events[name] = handler; } }, () => enabled, {
 now: () => clock, system: () => ({ text: 'CPU: 12% · RAM: 8.0GB/16.0GB (50%)', cpu: { idle: 1, total: 2 } }), fetch: fakeFetch,
 interval: callback => { tick = callback; intervalCount++; return { unref() {} }; }, clear: () => { cleared++; },
});
const flush = () => new Promise(resolve => setImmediate(resolve));
events.session_start({}, ctx);
assert.equal(intervalCount, 1); assert.equal(fetches.length, 1);
assert.match(statuses.at(-1), /quota: loading.*CPU: 12%.*RAM:/);
fetches[0].resolve({ ...quota, fetchedAt: clock }); await flush();
assert.match(statuses.at(-1), /5h: 51%.*7d: 0%.*CPU:/);
tick(); assert.equal(fetches.length, 1, 'quota refresh is throttled');
clock += 60000; tick(); assert.equal(fetches.length, 2);
clock += 8000; tick(); assert.match(statuses.at(-1), /quota: unavailable/);
const beforeChange = fetches[1];
ctx.model = other; events.model_select({}, ctx);
assert.equal(beforeChange.signal.aborted, true);
assert.equal(fetches.length, 3);
beforeChange.resolve(quota); await flush();
assert.doesNotMatch(statuses.at(-1), /51%/);
fetches[2].resolve(undefined); await flush();
assert.match(statuses.at(-1), /quota: unavailable.*CPU:/);
// Repeated startup behaves like a reload and never keeps the previous interval.
events.session_start({}, ctx); assert.equal(cleared, 1); assert.equal(intervalCount, 2);
const pending = fetches.at(-1), beforeStop = statuses.length;
events.session_shutdown();
assert.equal(cleared, 2); assert.equal(pending.signal.aborted, true);
assert.equal(statuses.at(-1), undefined);
pending.resolve(quota); await flush();
assert.equal(statuses.length, beforeStop + 1, 'late completion cannot republish after shutdown');
enabled = false; events.session_start({}, ctx); assert.equal(intervalCount, 2);
enabled = true; events.session_start({}, { ...ctx, mode: 'rpc' }); assert.equal(intervalCount, 2);
ctx.model = { ...codex, provider: 'router' }; branch = [];
const beforeRouter = fetches.length;
events.session_start({}, ctx);
assert.equal(fetches.length, beforeRouter, 'router credentials are never used');
assert.match(statuses.at(-1), /quota: unavailable.*CPU:/);
events.message_end({ message: { role: 'assistant', provider: codex.provider, model: codex.id } }, ctx);
assert.equal(fetches.at(-1).model, codex);
const routed = fetches.at(-1);
events.session_tree({}, ctx);
assert.equal(routed.signal.aborted, true, 'branch navigation clears the previous physical provider');
routed.resolve(quota); await flush();
assert.doesNotMatch(statuses.at(-1), /51%/);
ctx.model = codex; events.model_select({}, ctx);
const stalled = fetches.at(-1);
await new Promise(resolve => setTimeout(resolve, 8100));
assert.equal(stalled.signal.aborted, true, 'the request is bounded even when the dependency ignores cancellation');
assert.match(statuses.at(-1), /quota: unavailable.*RAM:/);
events.session_shutdown();
// Auth completing after cancellation must never transmit credentials.
let releaseAuth;
const slowContext = { ...ctx, modelRegistry: { getProviderAuth: () => new Promise(resolve => { releaseAuth = resolve; }) } };
const abort = new AbortController();
const late = fetchQuota(slowContext, codex, abort.signal, response);
abort.abort(); releaseAuth({ auth: { apiKey: 'test-key' } });
await assert.rejects(late, { name: 'AbortError' });
assert.equal(requests, 1);
console.log('PASS: built-in system metrics, quota parsing/expiry, secure requests, router attribution, refresh throttle, model changes, reload/shutdown and late auth cancellation');
