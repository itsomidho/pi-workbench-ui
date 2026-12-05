import os from 'node:os';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

type Model = NonNullable<ExtensionContext['model']>;
type CpuTimes = { idle: number; total: number };
type Window = { usedPercent?: number; resetAt?: number };
export type Quota = { primary?: Window; secondary?: Window; fetchedAt: number };
const STATUS_KEY = 'workbench-system-usage';
const REFRESH_MS = 5_000;
const QUOTA_REFRESH_MS = 60_000;
const MAX_AGE_MS = 68_000;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

export function readQuota(value: unknown, now = Date.now()): Quota | undefined {
  const root = record(value), data = root.rate_limit ? record(root.rate_limit) : root;
  const window = (value: unknown): Window | undefined => {
    const w = record(value);
    const used = w.used_percent ?? w.usedPercent ?? w.utilization;
    const reset = w.reset_at ?? w.resetAt ?? w.resets_at;
    const usedPercent = finite(used) && used >= 0 && used <= 100 ? used : undefined;
    const resetAt = finite(reset) && reset >= 0 ? (reset < 10_000_000_000 ? reset * 1_000 : reset) : undefined;
    return usedPercent === undefined && resetAt === undefined ? undefined : { usedPercent, resetAt };
  };
  const primary = window(data.primary_window ?? data.primaryWindow ?? data.five_hour);
  const secondary = window(data.secondary_window ?? data.secondaryWindow ?? data.seven_day);
  return primary || secondary ? { primary, secondary, fetchedAt: now } : undefined;
}

const duration = (ms: number) => {
  if (ms <= 0) return 'now';
  const minutes = Math.ceil(ms / 60_000);
  return minutes >= 1440 ? `${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`
    : minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
};
const bytes = (n: number) => `${(n / 1024 ** 3).toFixed(1)}GB`;
export function cpuTimes(): CpuTimes | undefined {
  const cpus = os.cpus();
  if (!cpus.length) return undefined;
  return cpus.reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle,
    total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });
}
export function systemStatus(previous: CpuTimes | undefined, ctx: ExtensionContext, now = Date.now()) {
  const current = cpuTimes();
  const cpu = previous && current && current.total > previous.total
    ? Math.max(0, Math.min(100, 100 * (1 - (current.idle - previous.idle) / (current.total - previous.total)))) : undefined;
  const parts = [`CPU: ${cpu === undefined ? '—' : `${Math.round(cpu)}%`}`];
  const total = os.totalmem(), free = os.freemem();
  if (total > 0 && free >= 0 && free <= total) parts.push(`RAM: ${bytes(total - free)}/${bytes(total)} (${Math.round(100 * (total - free) / total)}%)`);
  const load = os.loadavg()[0];
  if (finite(load)) parts.push(`load: ${load.toFixed(2)}`);
  const started = Date.parse(ctx.sessionManager.getHeader()?.timestamp ?? '');
  if (finite(started)) parts.push(`session: ${Math.floor(Math.max(0, now - started) / 60_000)}m`);
  return { text: parts.join(' · '), cpu: current };
}
export function quotaStatus(quota: Quota | undefined, now = Date.now()): string {
  if (!quota || now - quota.fetchedAt >= MAX_AGE_MS) return 'quota: unavailable';
  const window = (name: string, w?: Window) => !w ? '' : `${name}: ${[
    w.usedPercent === undefined ? '' : `${Math.round(w.usedPercent)}% used`,
    w.resetAt === undefined ? '' : `reset ${duration(w.resetAt - now)}`,
  ].filter(Boolean).join(' ')}`;
  return [window('5h', quota.primary), window('7d', quota.secondary)].filter(Boolean).join(' · ');
}

// A virtual router is not a quota provider. Use only its latest recorded physical
// response, resolved through the registry; never borrow another account's quota.
export function usageModel(ctx: ExtensionContext, message?: any): Model | undefined {
  if (ctx.model?.provider !== 'router') return ctx.model;
  const last = message ?? ctx.sessionManager.getBranch().findLast((entry: any) =>
    entry.type === 'message' && entry.message?.role === 'assistant')?.message;
  if (!last || last.provider === 'router') return undefined;
  return ctx.modelRegistry.find(last.provider, last.model);
}
export async function fetchQuota(ctx: ExtensionContext, model: Model, signal: AbortSignal, request = fetch): Promise<Quota | undefined> {
  // Only the known Codex quota protocol is queried, not arbitrary chat providers.
  if (model.api !== 'openai-codex-responses' || model.provider === 'router') return undefined;
  const resolution = await ctx.modelRegistry.getProviderAuth(model.provider);
  signal.throwIfAborted();
  const auth = resolution?.auth;
  const url = new URL(auth?.baseUrl || model.baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  url.search = ''; url.hash = '';
  url.pathname = url.pathname.replace(/\/$/, '').replace(/\/codex$/, '') + '/wham/usage';
  const headers = new Headers({ Accept: 'application/json' });
  for (const [key, value] of Object.entries(auth?.headers ?? {})) if (typeof value === 'string') headers.set(key, value);
  if (auth?.apiKey && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${auth.apiKey}`);
  if (!headers.has('Authorization')) return undefined;
  if (auth?.apiKey && !headers.has('ChatGPT-Account-ID')) {
    try {
      const claims = JSON.parse(Buffer.from(auth.apiKey.split('.')[1], 'base64url').toString('utf8'));
      const id = claims?.['https://api.openai.com/auth']?.chatgpt_account_id;
      if (typeof id === 'string') headers.set('ChatGPT-Account-ID', id);
    } catch { /* Opaque credentials do not necessarily contain an account ID. */ }
  }
  const response = await request(url, { headers, signal, redirect: 'error' });
  if (!response.ok) return undefined;
  return readQuota(await response.json());
}

type Dependencies = {
  now: () => number;
  system: typeof systemStatus;
  fetch: typeof fetchQuota;
  interval: typeof setInterval;
  clear: typeof clearInterval;
};
export function registerUsageStatus(pi: ExtensionAPI, enabled: () => boolean, dependencies: Partial<Dependencies> = {}) {
  const deps: Dependencies = { now: Date.now, system: systemStatus, fetch: fetchQuota, interval: setInterval, clear: clearInterval, ...dependencies };
  let ctx: ExtensionContext | undefined, model: Model | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let controller: AbortController | undefined;
  let generation = 0, lastFetch = -Infinity;
  let quota: Quota | undefined, previousCpu: CpuTimes | undefined;
  let pending = false;
  const publish = () => {
    if (!ctx) return;
    try {
      const system = deps.system(previousCpu, ctx, deps.now());
      previousCpu = system.cpu;
      const label = pending && !quota ? 'quota: loading' : quotaStatus(quota, deps.now());
      ctx.ui.setStatus(STATUS_KEY, enabled() ? `${label} · ${system.text}` : undefined);
    } catch { /* Optional metrics must not interrupt the agent. */ }
  };
  const refresh = async () => {
    if (!ctx || !model || pending || deps.now() - lastFetch < QUOTA_REFRESH_MS || !enabled()) return;
    const current = generation, context = ctx, selected = model;
    lastFetch = deps.now(); pending = true;
    const abort = controller = new AbortController();
    // Bound auth resolution as well as network time; late auth cannot send a request.
    const timeout = setTimeout(() => abort.abort(), 8_000);
    let onAbort: () => void = () => {};
    const cancelled = new Promise<undefined>(resolve => { onAbort = () => resolve(undefined); abort.signal.addEventListener('abort', onAbort, { once: true }); });
    try {
      const next = await Promise.race([deps.fetch(context, selected, abort.signal), cancelled]);
      if (generation === current) quota = next;
    } catch { if (generation === current) quota = undefined; }
    finally {
      clearTimeout(timeout); abort.signal.removeEventListener('abort', onAbort);
      if (generation === current) { pending = false; controller = undefined; publish(); }
    }
  };
  const select = (context: ExtensionContext, next: Model | undefined) => {
    ctx = context;
    if (model?.provider === next?.provider && model?.id === next?.id && model?.baseUrl === next?.baseUrl) return;
    generation++; controller?.abort(); controller = undefined;
    pending = false; quota = undefined; lastFetch = -Infinity; model = next;
  };
  const stop = () => {
    generation++; controller?.abort(); controller = undefined;
    if (timer !== undefined) deps.clear(timer);
    timer = undefined; pending = false; quota = undefined; previousCpu = undefined; model = undefined; lastFetch = -Infinity;
    try { ctx?.ui.setStatus(STATUS_KEY, undefined); } catch { /* Best effort shutdown. */ }
    ctx = undefined;
  };
  pi.on('session_start', (_event, context) => {
    stop();
    if (!context.hasUI || context.mode !== 'tui' || !enabled()) return;
    select(context, usageModel(context));
    void refresh(); publish();
    timer = deps.interval(() => { publish(); void refresh(); }, REFRESH_MS);
    timer.unref?.();
  });
  const update = (context: ExtensionContext, message?: any) => {
    if (timer === undefined) return;
    select(context, usageModel(context, message));
    void refresh(); publish();
  };
  pi.on('model_select', (_event, context) => update(context));
  pi.on('session_tree', (_event, context) => update(context));
  pi.on('message_end', (event, context) => { if (event.message.role === 'assistant') update(context, event.message); });
  pi.on('session_shutdown', stop);
}
