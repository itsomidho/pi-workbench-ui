import { CustomEditor, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Text, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type TUI } from '@earendil-works/pi-tui';
import { Type } from 'typebox';
import { stripVTControlCharacters } from 'node:util';
import { defaults, loadSettings, saveSetting, settingsPath } from './settings.ts';
import { registerAsk } from './ask.ts';
import { registerPromptBorders } from './prompt-borders.ts';
import { registerTokenUsage } from './token-usage.ts';
import { registerTaskUsage } from './task-usage.ts';
import { PromptHistory, promptText, registerPromptSuggestions, renderHistoryGhost } from './prompt-suggestions.ts';
import { registerActivityStatus } from './activity-status.ts';
import { openChangesPanel } from './changes-panel.ts';
import { openCommandHelp, todoCommandCompletions, uiCommandCompletions } from './command-help.ts';
import { ActivityPulse } from './activity-pulse.ts';
import { layoutFooter } from './footer-layout.ts';
import { renderModal } from './modal-frame.ts';
import { registerUsageStatus } from './usage-status.ts';

type Item = { text: string; status: 'pending' | 'in_progress' | 'completed'; role?: string };
type Plan = { title: string; items: Item[]; workflow?: string };
const assignmentLabelPattern = '^[A-Za-z0-9][A-Za-z0-9._/-]*$';
const assignmentLabelMaxLength = 48;
const assignmentLabelRegex = new RegExp(assignmentLabelPattern);
const validAssignmentLabel = (label: unknown) => label === undefined ||
  (typeof label === 'string' && label.length <= assignmentLabelMaxLength && assignmentLabelRegex.test(label));
const optionalAssignmentLabel = (description: string) => Type.Optional(Type.String({
  minLength: 1, maxLength: assignmentLabelMaxLength, pattern: assignmentLabelPattern, description,
}));
const empty = (): Plan => ({ title: 'Tasks', items: [] });
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
// Presentation-only state: scrolling never changes the durable TODO plan.
export class TodoViewport {
  readonly size = 4;
  private manualStart?: number;
  get following() { return this.manualStart === undefined; }
  reset() { this.manualStart = undefined; }
  start(items: readonly Item[]) {
    const active = items.findIndex(item => item.status === 'in_progress');
    const target = active >= 0 ? active : items.findIndex(item => item.status === 'pending');
    const lastStart = Math.max(0, items.length - this.size);
    // Keep context around unfinished work; a completed plan ends on its final page.
    const automaticStart = target >= 0 ? Math.max(0, target - 2) : lastStart;
    const start = Math.max(0, Math.min(lastStart, this.manualStart ?? automaticStart));
    if (this.manualStart !== undefined) this.manualStart = start;
    return start;
  }
  scroll(delta: number, items: readonly Item[]) {
    if (items.length <= this.size) return;
    this.manualStart = Math.max(0, Math.min(items.length - this.size, this.start(items) + delta));
  }
}
// Native renderers can leave a diff background active at a wrapped line end.
// Reset all SGR attributes before painting padding or another component.
const closeStyles = (text: string) => text.includes('\x1b[') ? text + '\x1b[0m' : text;

const gutterPadding = (width: number, padding: number) => Math.min(padding, Math.max(0, Math.floor((width - 1) / 2)));

export function gutterLine(line: string, width: number, padding = 1): string {
  const pad = gutterPadding(width, padding);
  const inner = Math.max(0, width - pad * 2);
  // Most rows already fit (framed tools, wrapped footer rows, and short labels).
  // Avoid running the ANSI truncation pass as well as a width scan for those rows.
  const lineWidth = visibleWidth(line);
  const text = inner > 0 && lineWidth <= inner ? line : truncateToWidth(line, inner);
  const textWidth = text === line ? lineWidth : visibleWidth(text);
  return ' '.repeat(pad) + closeStyles(text) + ' '.repeat(Math.max(0, inner - textWidth) + pad);
}

function gutter(child: Component, padding = 1): Component {
  let previous: string[] | undefined;
  let cached: string[] = [];
  let cachedWidth = -1;
  return {
    invalidate() { child.invalidate(); },
    render(width) {
      const pad = gutterPadding(width, padding);
      const lines = child.render(Math.max(0, width - pad * 2));
      if (lines === previous && width === cachedWidth) return cached;
      previous = lines; cachedWidth = width;
      return cached = lines.map(line => gutterLine(line, width, padding));
    },
  };
}

// Keep the native renderers: syntax highlighting, diffs, images, and expansion
// still belong to Pi. Only add a thin frame; never intercept execution.
export function frame(child: Component, label: string | (() => string), edge: 'top' | 'bottom', color: (s: string) => string, outputHeading = false, layout = defaults, literalOutput = false, rightLabel?: () => string): Component {
  let previous: string[] | undefined;
  let cached: string[] = [];
  let cacheKey = '';
  return {
    invalidate() { child.invalidate(); },
    render(width) {
      if (width < 4) return child.render(width).map(line => closeStyles(truncateToWidth(line, width)));
      const inner = width - 2;
      const lead = '─'.repeat(Math.min(2, inner));
      const title = truncateToWidth(` ${typeof label === 'function' ? label() : label} `, inner - visibleWidth(lead), '');
      const usage = edge === 'bottom' ? rightLabel?.() ?? '' : '';
      const right = usage ? ` ${usage} ──` : '';
      const inlineUsage = right && visibleWidth(lead + title + right) + 1 <= inner;
      const corner = edge === 'top' ? '╮' : '╯';
      const rule = color((edge === 'top' ? '╭' : '╰') + lead + title + '─'.repeat(Math.max(0, inner - visibleWidth(lead) - visibleWidth(title) - (inlineUsage ? visibleWidth(right) : 0)))) + (inlineUsage ? ` ${usage} ` + color('──' + corner) : color(corner));
      const padding = Math.min(layout.padding, Math.max(0, Math.floor((inner - 1) / 2)));
      const contentWidth = inner - padding * 2;
      const lines = child.render(contentWidth);
      const side = color('│');
      const key = `${width}:${rule}:${side}:${usage}`;
      if (lines === previous && key === cacheKey) return cached;
      previous = lines; cacheKey = key;
      const hasOutput = lines.some(line => {
        const text = stripVTControlCharacters(line).trim();
        return text && (literalOutput || (text !== '(no output)' && !/^(?:Took|Elapsed) \d+(?:\.\d+)?(?:ms|s|m|h)(?:\s+\d+(?:\.\d+)?[smh])*$/.test(text)));
      });
      const body = (outputHeading && !hasOutput ? [] : lines).map(line => side + ' '.repeat(padding) + closeStyles(line) + ' '.repeat(Math.max(0, contentWidth - visibleWidth(line)) + padding) + side);
      const heading = truncateToWidth(' Output ', inner - visibleWidth(lead), '');
      const separator = color('├' + lead + heading + '─'.repeat(Math.max(0, inner - visibleWidth(lead) - visibleWidth(heading))) + '┤');
      const blank = side + ' '.repeat(inner) + side;
      const space = Array(layout.verticalPadding).fill(blank);
      const usageRows = usage && !inlineUsage ? wrapTextWithAnsi(usage, contentWidth).map(line => side + ' '.repeat(padding) + color(truncateToWidth(line, contentWidth)) + ' '.repeat(Math.max(0, contentWidth - visibleWidth(line)) + padding) + side) : [];
      // At narrow widths, inline usage becomes a footer row. Let those rows
      // occupy the existing bottom breathing room before adding more height.
      const trailingSpace = hasOutput ? space.slice(usageRows.length) : [];
      return cached = edge === 'top' ? [rule, ...space, ...body, ...space] : [...(outputHeading && hasOutput ? [separator, ...space] : []), ...body, ...trailingSpace, ...usageRows, rule];
    },
  };
}

export function toolTitle(name: string, args: any, activeTask?: string): string {
  if (name === 'bash' || name === 'powershell') {
    const first = typeof args?.command === 'string' ? args.command.split('\n').find((line: string) => line.trim())?.trim() : undefined;
    if (first?.startsWith('#') && !first.startsWith('#!')) return clean(first.replace(/^#+\s*/, ''));
    // Never borrow unrelated TODO text for concurrent tool calls.
    return first ? `${name} · ${clean(first)}` : name;
  }
  const path = args?.path ?? args?.file_path;
  return typeof path === 'string' ? `${name} · ${clean(path)}` : name;
}

export function preview(child: Component, limit: number, expanded: boolean, rawText = '', shell = false): Component {
  let previous: string[] | undefined, cached: string[] = [], cachedWidth = -1;
  return {
    invalidate() { child.invalidate(); previous = undefined; },
    render(width) {
      const source = child.render(width);
      if (source === previous && cachedWidth === width) return cached;
      previous = source; cachedWidth = width;
      let lines = source;
      const last = stripVTControlCharacters(source.at(-1) ?? '').trim();
      if (shell && /^(?:Took|Elapsed) \d/.test(last) && !rawText.split('\n').some(line => line.trim() === last)) lines = source.slice(0, -1);
      if (!expanded && lines.length > limit) return cached = [...lines.slice(0, limit), truncateToWidth(`… ${lines.length - limit} more lines · expand tool to view`, width)];
      return cached = lines;
    },
  };
}

export function validPlan(value: unknown): value is Plan {
  if (!value || typeof value !== 'object') return false;
  const p = value as Plan;
  return typeof p.title === 'string' && p.title.length <= 120 && validAssignmentLabel(p.workflow) &&
    Array.isArray(p.items) && p.items.length <= 50 && p.items.every(i => i && typeof i.text === 'string' &&
      i.text.length > 0 && i.text.length <= 500 && ['pending', 'in_progress', 'completed'].includes(i.status) && validAssignmentLabel(i.role)) &&
    p.items.filter(i => i.status === 'in_progress').length <= 1;
}

export function footerStats(entries: any[], branch: any[]) {
  const fields = ['input', 'output', 'cacheRead', 'cacheWrite', 'cost'] as const;
  type Field = typeof fields[number];
  const totals: Record<Field, number | null> = { input: null, output: null, cacheRead: null, cacheWrite: null, cost: null };
  const missing = new Set<Field>();
  const valid = (value: unknown, cost = false): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && (cost || Number.isSafeInteger(value));
  for (const entry of entries) {
    const message = entry.type === 'message' ? entry.message : undefined;
    const usage = message && ['assistant', 'toolResult'].includes(message.role) ? message.usage :
      ['usage', 'compaction', 'branch_summary'].includes(entry.type) ? entry.usage : undefined;
    // Ordinary tools don't independently incur model usage. An assistant without
    // usage, however, must not silently turn an unknown bill into a free response.
    if (!usage && message?.role !== 'assistant') continue;
    for (const field of fields) {
      const value = field === 'cost' ? usage?.cost?.total : usage?.[field];
      if (!valid(value, field === 'cost')) { missing.add(field); continue; }
      const sum = (totals[field] ?? 0) + value;
      if (!valid(sum, field === 'cost')) { missing.add(field); continue; }
      totals[field] = sum;
    }
  }
  const last = branch.findLast(entry => entry.type === 'message' && entry.message.role === 'assistant')?.message;
  const usage = last?.usage;
  const prompt = [usage?.input, usage?.cacheRead, usage?.cacheWrite];
  const size = prompt.every(value => valid(value)) ? prompt.reduce((sum, value) => sum + value, 0) : undefined;
  const cacheHit = size !== undefined && Number.isSafeInteger(size) && size > 0 ? usage.cacheRead / size * 100 : undefined;
  const partial = Object.fromEntries(fields.map(field => [field, totals[field] !== null && missing.has(field)])) as Record<Field, boolean>;
  return { totals, partial, cacheHit, last };
}

export function formatFooterUsage({ totals, partial, cacheHit }: ReturnType<typeof footerStats>): string {
  const value = (key: keyof typeof totals, format: (n: number) => string = formatTokens) => {
    const count = totals[key];
    // Keep partial lower bounds exact; rounding up would overstate the bound.
    return count === null ? '—' : partial[key] ? `≥${count}` : format(count);
  };
  return [`↑${value('input')}`, `↓${value('output')}`,
    ...(totals.cacheRead !== 0 || partial.cacheRead ? [`R${value('cacheRead')}`] : []),
    ...(totals.cacheWrite !== 0 || partial.cacheWrite ? [`W${value('cacheWrite')}`] : []),
    ...(cacheHit !== undefined ? [`CH${cacheHit.toFixed(1)}%`] : []),
    `$${value('cost', n => n.toFixed(3))}`].join(' ');
}

const formatTokens = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}m` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export default function (pi: ExtensionAPI) {
  let settings = { ...defaults };
  let settingsError: string | undefined;
  try { settings = loadSettings(); } catch (error: any) { settings.enabled = false; settingsError = error.message; }
  registerAsk(pi, () => settings.enabled, () => settings.padding);
  registerPromptBorders(pi, () => settings);
  registerTaskUsage(pi, () => settings.enabled);
  registerUsageStatus(pi, () => settings.enabled && settings.usageStatus);
  let editorUI: TUI | undefined;
  const suggestions = registerPromptSuggestions(pi, () => settings.enabled && settings.promptSuggestions && !!editorUI, () => editorUI?.requestRender());
  const promptHistory = new PromptHistory();
  pi.on('message_end', (event, ctx) => {
    if (ctx.mode === 'tui' && settings.enabled && settings.promptSuggestions && event.message.role === 'user') {
      promptHistory.remember(promptText(event.message.content));
    }
  });
  let activeUI: TUI | undefined;
  const pulse = new ActivityPulse(() => activeUI?.requestRender(), () => ({ reducedMotion: settings.reducedMotion, pulseSpeed: settings.pulseSpeed }));
  const tokenUsage = registerTokenUsage(pi, () => settings.enabled && settings.tokenUsage, () => activeUI?.requestRender());
  const pendingTitles = new Map<string, string>();
  const titles = new Map<string, string>();
  const activity = registerActivityStatus(pi, () => settings.enabled && settings.activityStatus, id => titles.get(id), () => settings.activityChars);
  pi.registerTool({
    name: 'ui_title', label: 'Display title', executionMode: 'sequential',
    description: 'Set a short display description for the next call of a named tool. Does not execute that tool.',
    promptGuidelines: ['Use ui_title before a tool call to describe its task, or start shell commands with a descriptive # comment.'],
    parameters: Type.Object({ tool: Type.String({ minLength: 1, maxLength: 120 }), description: Type.String({ minLength: 1, maxLength: 120 }) }),
    async execute(_id, args) {
      pendingTitles.set(args.tool, clean(args.description));
      return { content: [{ type: 'text', text: 'Title set' }], details: undefined };
    },
  });
  pi.on('tool_call', (event, ctx) => {
    const title = pendingTitles.get(event.toolName);
    if (!title) return;
    titles.set(event.toolCallId, title);
    pendingTitles.delete(event.toolName);
    pi.appendEntry('workbench-title', { id: event.toolCallId, title });
    activity.updateTitle(ctx, event.toolCallId, title);
  });
  pi.on('agent_start', () => {
    agentRunning = true;
    pulse.set('agent', true);
    activeUI?.requestRender();
  });
  pi.on('agent_settled', (_event, ctx) => {
    agentRunning = false;
    pulse.set('agent', false);
    pendingTitles.clear();
    // Repaint the TODO widget so an unfinished plan drops to "resumable" once
    // the turn settles. Presentation-only: the plan is never mutated here.
    if (settings.enabled && ctx?.mode === 'tui' && plan.items.length) refresh(ctx);
    // A clean fullscreen repaint clears stale rows left after streaming or
    // component height changes. Never deduplicate or modify message content.
    if (settings.enabled && activeUI?.mode === 'fullscreen') activeUI.requestRender(true);
  });
  pi.on('session_shutdown', () => { agentRunning = false; pulse.reset(); activeUI = undefined; editorUI = undefined; promptHistory.clear(); });
  pi.registerCommand('ui', {
    description: 'help | changes | settings | set <key> <value> | redraw | reset | enable',
    getArgumentCompletions: uiCommandCompletions,
    handler: async (args, ctx) => {
      const [action, key, ...parts] = args.trim().split(/\s+/);
      try {
        if (action === 'help') {
          if (key) ctx.ui.notify('Usage: /ui help', 'info');
          else await openCommandHelp(ctx, settings.enabled, settings);
          return;
        }
        if (action === 'changes') {
          if (key) ctx.ui.notify('Usage: /ui changes', 'info');
          else if (!settings.enabled) ctx.ui.notify('Custom UI is disabled; use /ui enable first.', 'info');
          else await openChangesPanel(ctx);
          return;
        }
        if (action === 'redraw') {
          if (activeUI) activeUI.requestRender(true);
          else ctx.ui.notify('No active custom UI to redraw.', 'info');
          return;
        }
        if (action === 'reset' || action === 'enable') settings = saveSetting(settings, 'enabled', action === 'enable');
        else if (action === 'set') {
          let value: unknown; try { value = JSON.parse(parts.join(' ')); } catch { value = parts.join(' '); }
          settings = saveSetting(settings, key, value);
        } else { ctx.ui.notify(settingsPath() + '\n' + JSON.stringify(settings, null, 2), 'info'); return; }
        await ctx.reload();
      } catch (error: any) { ctx.ui.notify(error.message, 'error'); }
    },
  });
  let plan = empty();
  let agentRunning = false;
  let visible = true;
  let peek: ReturnType<TUI['showOverlay']> | undefined;
  let peekStart = 0;
  const peekPageSize = 10;
  const peekMargin = 1;
  const peekMaxHeight = 28;
  const peekFits = (columns: number, rows: number) => columns >= 100 && rows >= 20;
  const closePeek = () => { peek?.hide(); peek = undefined; };
  const resetPeek = () => { peekStart = 0; };
  const todoViewport = new TodoViewport();
  const workflowLabel = () => plan.items.length && plan.workflow ? `Workflow/skill: ${plan.workflow}` : '';
  const roleLabel = (item: Item) => item.role ? ` · Assigned: ${item.role}` : '';
  // `/think` comes from Pi Workbench, not this package. Suggest it only when the
  // session actually exposes that command, so other projects get a plain hint.
  let thinkHint = false;
  const detectThinkHint = () => {
    try { thinkHint = pi.getCommands().some(command => command.name === 'think' || command.name === 'skill:think'); }
    catch { thinkHint = false; }
  };
  const refresh = (ctx: ExtensionContext) => {
    if (ctx.mode !== 'tui') return;
    if (peek) activeUI?.requestRender();
    detectThinkHint();
    ctx.ui.setWidget('todos', settings.enabled && settings.todos && visible ? (tui, theme) => ({
      invalidate() {},
      render(width: number) {
        // Pi evaluates overlay visibility on resize; use the same test for the widget.
        if (peek && peekFits(tui.terminal.columns, tui.terminal.rows)) return [];
        const done = plan.items.filter(i => i.status === 'completed').length;
        const start = todoViewport.start(plan.items);
        const shown = plan.items.slice(start, start + todoViewport.size);
        const rowWidth = width - 2 * gutterPadding(width, settings.padding);
        const workflow = workflowLabel();
        const resumable = plan.items.some(i => i.status !== 'completed') && !agentRunning;
        if (settings.focusMode) {
          if (!plan.items.length) return [];
          const item = plan.items.find(i => i.status === 'in_progress') ?? plan.items.find(i => i.status === 'pending');
          const detail = item ? `${clean(item.text)}${roleLabel(item)}` : clean(plan.title);
          return [gutterLine(theme.fg('accent', `TODO ${done}/${plan.items.length} · ${detail}${resumable ? ' · resumable' : ''}`), width, settings.padding)];
        }
        return ['', theme.fg('accent', `TODO · ${clean(plan.title)} · ${done}/${plan.items.length}${resumable ? ' · resumable' : ''}`),
          ...(workflow ? [theme.fg('dim', `  ${workflow}`), ''] : ['']),
          ...(shown.length ? shown.map(i => {
            const row = `  ${i.status === 'completed' ? '✓' : i.status === 'in_progress' ? '▸' : '□'}  ${clean(i.text)}`;
            const role = roleLabel(i);
            const textWidth = rowWidth - visibleWidth(role);
            // Avoid trading away most of a task title for its assignment at narrow widths.
            const showRole = role && textWidth >= Math.min(20, visibleWidth(row));
            const color = i.status === 'in_progress' ? pulse.color('accent', 'warning') : i.status === 'completed' ? 'success' : 'dim';
            return theme.fg(color, showRole ? truncateToWidth(row, textWidth) + role : row);
          }) : [theme.fg('dim', thinkHint
            ? '  No tasks yet · use /think to discuss and plan your task'
            : '  No tasks yet · ask Pi to create a plan')]),
          ...(plan.items.length > todoViewport.size ? [
            '',
            theme.fg('dim', truncateToWidth('  Commands: /todos peek · /todos all · /todos up/down', rowWidth)),
            theme.fg('dim', `  ${start + 1}–${start + shown.length} of ${plan.items.length} · Alt+K ↑ / Alt+J ↓ · ${todoViewport.following ? 'following' : '/todos follow'}`),
          ] : [theme.fg('dim', truncateToWidth('  Commands: /todos peek · /todos all', rowWidth))]),
          '',
        ].map(line => gutterLine(line, width, settings.padding));
      },
    }) : undefined);
  };
  const restore = (ctx: ExtensionContext) => {
    closePeek();
    resetPeek();
    todoViewport.reset();
    plan = empty();
    titles.clear(); pendingTitles.clear();
    for (const e of ctx.sessionManager.getBranch()) {
      if (e.type === 'custom' && e.customType === 'workbench-title' && typeof (e.data as any)?.id === 'string' && typeof (e.data as any)?.title === 'string') titles.set((e.data as any).id, (e.data as any).title);
      if (e.type === 'custom' && ['workbench-plan', 'omp-plan'].includes(e.customType) && validPlan(e.data)) plan = structuredClone(e.data);
    }
    promptHistory.clear();
    if (ctx.mode === 'tui' && settings.enabled && settings.promptSuggestions) {
      for (const entry of ctx.sessionManager.buildContextEntries()) {
        if (entry.type === 'message' && entry.message.role === 'user') promptHistory.remember(promptText(entry.message.content));
      }
    }
    refresh(ctx);
  };
  pi.on('input', (event, ctx) => {
    // Only new human/API prompts start a fresh completed plan. Internal
    // follow-ups, commands and empty inputs must not discard the display.
    const isCommand = /^\/[\w-]+(?::[\w-]+)?(?:\s|$)/.test(event.text.trimStart());
    if (event.source === 'extension' || (!event.text.trim() && !event.images?.length) || isCommand) return;
    if (plan.items.length === 0 || !plan.items.every(item => item.status === 'completed')) return;
    plan = empty();
    resetPeek();
    todoViewport.reset();
    pi.appendEntry('workbench-plan', plan);
    refresh(ctx);
  });
  pi.registerTool({
    name: 'todo_plan', label: 'TODO',
    description: 'Replace the session TODO plan. Send the complete list, keeping completed steps. At most one step may be in_progress.',
    promptSnippet: 'Maintain the visible session TODO panel',
    promptGuidelines: [
      'Use todo_plan for multi-step implementation work after approval, and update it as each step starts or completes. Do not mark unchecked work completed.',
      'Include the shared workflow or skill and per-step assigned roles when explicitly known. Keep those labels in subsequent full-plan updates; omit unknown labels. These are assignments, not evidence that an agent ran.',
    ],
    executionMode: 'sequential',
    parameters: Type.Object({
      title: Type.String({ maxLength: 120 }),
      workflow: optionalAssignmentLabel('Shared workflow or skill identifier, if explicitly known (e.g. wordpress-development).'),
      items: Type.Array(Type.Object({
        text: Type.String({ minLength: 1, maxLength: 500 }),
        status: Type.Union([Type.Literal('pending'), Type.Literal('in_progress'), Type.Literal('completed')]),
        role: optionalAssignmentLabel('Assigned role identifier, if explicitly known (e.g. qa). Not a verified agent identity.'),
      }), { maxItems: 50 }),
    }),
    async execute(_id, params, signal, _update, ctx) {
      if (signal?.aborted) throw new Error('Cancelled');
      if (!validPlan(params)) throw new Error('Invalid plan: check item text, statuses (at most one active step), and assignment labels');
      if (plan.title !== params.title || !params.items.length) {
        resetPeek();
        todoViewport.reset();
      }
      plan = structuredClone(params);
      // Custom entries also persist when invoked from codemode (nested tool
      // results are not separate transcript entries).
      pi.appendEntry('workbench-plan', plan);
      refresh(ctx);
      return { content: [{ type: 'text', text: `${plan.title}: ${plan.items.filter(i => i.status === 'completed').length}/${plan.items.length} completed` }], details: structuredClone(plan) };
    },
  });
  const scrollTodos = (delta: number, ctx: ExtensionContext) => {
    todoViewport.scroll(delta, plan.items);
    peekStart = Math.max(0, Math.min(Math.max(0, plan.items.length - peekPageSize), peekStart + delta));
    refresh(ctx);
  };
  for (const [key, delta] of [['alt+k', -1], ['alt+j', 1]] as const) {
    pi.registerShortcut(key, {
      description: `Scroll TODO panel ${delta < 0 ? 'up' : 'down'}`,
      handler: async ctx => {
        if (ctx.mode === 'tui' && settings.enabled && settings.todos && visible) scrollTodos(delta, ctx);
      },
    });
  }
  pi.registerCommand('todos', {
    description: 'Toggle TODO panel | all | peek | up | down | follow',
    getArgumentCompletions: todoCommandCompletions,
    handler: async (args, ctx) => {
      const action = args.trim();
      if (action === 'peek') {
        if (peek) { closePeek(); refresh(ctx); return; }
        const tui = activeUI;
        if (ctx.mode === 'tui' && settings.enabled && settings.todos && tui &&
          peekFits(tui.terminal.columns, tui.terminal.rows)) {
          peek = tui.showOverlay({
            invalidate() {},
            render(width) {
              const done = plan.items.filter(i => i.status === 'completed').length;
              const total = plan.items.length;
              const resumable = plan.items.some(i => i.status !== 'completed') && !agentRunning;
              const start = Math.min(peekStart, Math.max(0, total - peekPageSize));
              const shown = plan.items.slice(start, start + peekPageSize);
              const overflowing = total > peekPageSize;
              const thumbSize = overflowing ? Math.max(1, Math.floor((peekPageSize * peekPageSize) / total)) : 0;
              const thumbStart = overflowing ? Math.min(peekPageSize - thumbSize, Math.floor(start / Math.max(1, total - peekPageSize) * (peekPageSize - thumbSize))) : 0;
              const inner = Math.max(1, width - 4);
              const track = ctx.ui.theme.fg('borderMuted', '│');
              const thumb = ctx.ui.theme.fg('accent', '█');
              const withBar = (content: string, bar = track) => {
                if (!overflowing) return content;
                const text = truncateToWidth(content, Math.max(1, inner - 1));
                return text + ' '.repeat(Math.max(0, inner - 1 - visibleWidth(text))) + bar;
              };
              const workflow = workflowLabel();
              const height = Math.min(peekMaxHeight, tui.terminal.rows - 2 * peekMargin);
              // Reserve both borders, footer rows and section gaps before spacing tasks.
              const compactHeight = 2 + (workflow ? 2 : 0) + Math.max(1, shown.length) + 2 + Number(overflowing);
              const spaceTasks = !overflowing && compactHeight + shown.length - 1 <= height;
              const taskRows = shown.flatMap((i, index) => {
                const marker = i.status === 'completed' ? '✓' : i.status === 'in_progress' ? '▸' : '□';
                const bar = index >= thumbStart && index < thumbStart + thumbSize ? thumb : track;
                const row = withBar(`${marker} ${clean(i.text)}${roleLabel(i)}`, bar);
                return spaceTasks && index < shown.length - 1 ? [row, ''] : [row];
              });
              const rows = workflow ? [withBar(workflow), '', ...taskRows] : taskRows;
              if (!rows.length) rows.push(withBar('No tasks'));
              rows.push('', withBar('Commands: /todos all · /todos up/down'));
              if (overflowing) rows.push(withBar(`${start + 1}–${Math.min(total, start + shown.length)} of ${total} · Alt+K ↑ / Alt+J ↓`));
              return renderModal(ctx.ui.theme, width, height, `TODO ${done}/${total} · ${clean(plan.title)}${resumable ? ' · resumable' : ''}`, rows, '/todos peek to close', 'customMessageBg');
            },
          }, { anchor: 'top-right', width: '38%', minWidth: 42, maxHeight: peekMaxHeight, margin: peekMargin, nonCapturing: true,
            visible: peekFits });
          refresh(ctx);
          return;
        }
      }
      if (action === 'all' || action === 'peek') {
        const lines = plan.items.map(i => `[${i.status}] ${i.text}${roleLabel(i)}`);
        const workflow = workflowLabel();
        if (workflow) lines.unshift(workflow);
        ctx.ui.notify(lines.join('\n') || 'No tasks', 'info');
      } else if (['up', 'down', 'follow'].includes(action)) {
        visible = true;
        if (action === 'follow') { todoViewport.reset(); refresh(ctx); }
        else scrollTodos(action === 'up' ? -1 : 1, ctx);
      } else if (!action) { visible = !visible; refresh(ctx); }
      else ctx.ui.notify('Usage: /todos [all|peek|up|down|follow]', 'info');
    },
  });
  pi.on('session_shutdown', closePeek);
  pi.on('session_tree', (_event, ctx) => restore(ctx));
  pi.on('session_start', (_event, ctx) => {
    if (settingsError && ctx.hasUI) ctx.ui.notify(`${settingsError}. UI disabled; use /ui reset to repair settings.`, 'error');
    restore(ctx);
    if (ctx.mode !== 'tui' || !settings.enabled) return;
    // Do not replace an editor already owned by another extension.
    if (!ctx.ui.getEditorComponent()) {
      ctx.ui.setEditorComponent((tui, theme, keys) => {
        editorUI = tui;
        class WorkbenchEditor extends CustomEditor {
          private shownHistory?: { draft: string; suffix: string };
          private suggestionReady() {
            return settings.promptSuggestions && this.focused && !this.capturesViewportInput && ctx.isIdle();
          }
          private historySuffix(draft: string) {
            const cursor = this.getCursor();
            return cursor.line === 0 && cursor.col === draft.length ? promptHistory.suffix(draft) : undefined;
          }
          override handleInput(data: string) {
            if (matchesKey(data, 'right') && this.suggestionReady()) {
              const draft = this.getText();
              if (draft) {
                const visible = this.shownHistory;
                if (visible?.draft === draft && visible.suffix === this.historySuffix(draft)) {
                  this.shownHistory = undefined;
                  this.insertTextAtCursor(visible.suffix);
                  return;
                }
              } else {
                const value = suggestions.current();
                if (value) {
                  suggestions.clear();
                  this.insertTextAtCursor(value);
                  return;
                }
              }
            }
            super.handleInput(data);
          }
          // Pi reapplies editorPaddingX after constructing custom editors and
          // when its settings change. Keep our content aligned with our border.
          override setPaddingX(_padding: number): void {
            super.setPaddingX(settings.padding);
          }
          protected renderTopBorder(width: number, hiddenLineCount: number): string {
            const inset = Math.min(settings.padding, Math.max(0, Math.floor((width - 1) / 2)));
            return ' '.repeat(inset) + super.renderTopBorder(Math.max(0, width - inset * 2), hiddenLineCount) + ' '.repeat(inset);
          }
          protected renderBottomBorder(width: number, hiddenLineCount: number): string {
            // Pi appends autocomplete rows after this border; never replace the last render row.
            const inset = Math.min(settings.padding, Math.max(0, Math.floor((width - 1) / 2)));
            return ' '.repeat(inset) + super.renderBottomBorder(Math.max(0, width - inset * 2), hiddenLineCount) + ' '.repeat(inset);
          }
          render(width: number) {
            this.borderColor = text => ctx.ui.theme.fg('borderMuted', text);
            const lines = [...super.render(width)];
            this.shownHistory = undefined;
            if (lines.length !== 3 || !this.suggestionReady()) return lines;
            const inset = Math.min(settings.padding, Math.max(0, Math.floor((width - 1) / 2)));
            const draft = this.getText();
            if (draft) {
              const suffix = this.historySuffix(draft);
              const row = suffix ? renderHistoryGhost(lines[1], suffix, width, inset, text => ctx.ui.theme.fg('dim', text)) : undefined;
              if (suffix && row !== undefined) {
                this.shownHistory = { draft, suffix };
                lines[1] = row;
              }
              return lines;
            }
            const value = suggestions.current();
            if (value) {
              // Keep Pi's cursor marker and fake cursor; only replace trailing padding.
              const row = lines[1].trimEnd();
              const available = width - inset - visibleWidth(row);
              if (available > 0) {
                const hint = '  [→]';
                const label = available >= visibleWidth(hint) + 8
                  ? truncateToWidth(value, available - visibleWidth(hint)) + hint
                  : truncateToWidth(value, available);
                lines[1] = row + ctx.ui.theme.fg('dim', label) + ' '.repeat(width - visibleWidth(row) - visibleWidth(label));
              }
            }
            return lines;
          }
        }
        const editor = new WorkbenchEditor(tui, theme, keys, { paddingX: settings.padding, embedWorkingStatus: true });
        // On reload Pi transfers the draft, but doesn't seed the replacement
        // editor's history. Use the same session projection as native resume.
        // Pi's addToHistory de-duplicates when startup also populates history.
        for (const entry of ctx.sessionManager.buildContextEntries()) {
          if (entry.type !== 'message' || entry.message.role !== 'user') continue;
          editor.addToHistory(promptText(entry.message.content));
        }
        return editor;
      });
    }
    ctx.ui.setFooter((tui, theme, data) => {
      activeUI = tui;
      const unsubscribe = data.onBranchChange(() => tui.requestRender());
      let leaf: string | null | undefined;
      let stats = footerStats([], []);
      let cachedUsage: ReturnType<ExtensionContext['getContextUsage']>;
      let usageModel: unknown;
      let footerKey: string | undefined;
      let footerLines: string[] = [];
      return {
        dispose() {
          unsubscribe();
          if (activeUI === tui) activeUI = undefined;
        },
        // Clear themed output, not the underlying session projections.
        invalidate() { footerKey = undefined; },
        render(width) {
          const current = ctx.sessionManager.getLeafId();
          const changed = leaf !== current;
          if (changed) {
            leaf = current;
            stats = footerStats(ctx.sessionManager.getEntries(), ctx.sessionManager.getBranch());
          }
          if (changed || usageModel !== ctx.model) {
            usageModel = ctx.model;
            cachedUsage = ctx.getContextUsage();
          }
          const usage = cachedUsage;
          const branch = data.getGitBranch();
          const cwd = process.env.HOME && ctx.cwd.startsWith(process.env.HOME + '/') ? '~' + ctx.cwd.slice(process.env.HOME.length) : ctx.cwd;
          const sessionName = ctx.sessionManager.getSessionName();
          const location = clean(`${cwd}${branch ? ` (${branch})` : ''}${sessionName ? ` · ${sessionName}` : ''}`);
          const shortLocation = clean(`${cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd}${branch ? ` (${branch})` : ''}`);
          const { last } = stats;
          const window = usage?.contextWindow ?? ctx.model?.contextWindow;
          const context = `ctx ${usage?.percent != null ? usage.percent.toFixed(1) + '%' : '?'}${window ? '/' + formatTokens(window) : ''}`;
          const selected = ctx.model ? `${ctx.model.provider ? ctx.model.provider + '/' : ''}${ctx.model.id}` : 'no model';
          const physical = last?.provider && last?.model && last.provider !== 'router' ? `${last.provider}/${last.model}` : undefined;
          const routed = ctx.model?.provider === 'router';
          const modelLine = clean(`${selected} · ${pi.getThinkingLevel()}${routed ? ` → ${physical ?? 'unknown'}${physical && last.thinkingLevel ? ` · ${last.thinkingLevel}` : ''}` : physical && physical !== selected ? ` · last: ${physical}` : ''}`);
          const shortModel = clean(routed ? `router → ${physical ? last.model : 'unknown'}` : `${ctx.model?.id ?? 'no model'} · ${pi.getThinkingLevel()}`);
          // The built-in collector owns system/quota metrics. Retain the legacy
          // companion only when built-in metrics are disabled, avoiding duplicate rows.
          const statusGroups = [...data.getExtensionStatuses().entries()].filter(([key]) => {
            if (settings.focusMode && ['workbench-system-usage', 'workbench-turn-usage', 'usage-limits'].includes(key)) return false;
            return key !== 'usage-limits' || !settings.usageStatus;
          }).map(([key, value]) => {
            let text = stripVTControlCharacters(value);
            if (key === 'usage-limits') {
              // This extension right-aligns its duplicate phase using NBSPs
              // against the full terminal width. Our gutter reduces that width.
              text = stripVTControlCharacters(value).replace(/\u00a0+(?:Thinking|Running tools)\s*$/, '').trimEnd();
            }
            if (!text) return [];
            const parts = key === 'workbench-system-usage' ? text.split(' · ') : [text];
            return parts.filter(Boolean).map(part => {
              const color: 'error' | 'warning' | 'muted' = /\b(?:error|failed|expired|authentication|critical|exceeded)\b/i.test(part)
                ? 'error' : /\b(?:warning|attention|remaining|quota|unavailable|loading|stale)\b/i.test(part) ? 'warning' : 'muted';
              const icon = /^(?:quota|5h|7d)\b/i.test(part) ? '◌' : key === 'workbench-system-usage' ? '⚙' : key.includes('usage') ? '◌' : '•';
              return { text: part, color, icon };
            });
          }).flat().filter((group): group is NonNullable<typeof group> => !!group);
          const statuses = statusGroups.map(group => group.text).join(' · ');
          const inner = Math.max(0, width - Math.min(settings.padding, Math.max(0, Math.floor((width - 1) / 2))) * 2);
          if (inner === 0) return [''];
          const statusText = stripVTControlCharacters(statuses).replace(/[\r\n]/g, ' ');
          const statusColor: 'error' | 'warning' | 'muted' = /\b(?:error|failed|expired|authentication|critical|exceeded)\b/i.test(statusText) ? 'error' : /\b(?:warning|attention|remaining|quota|unavailable|loading|stale)\b/i.test(statusText) ? 'warning' : 'muted';
          const rows = {
            location, shortLocation, path: cwd, shortPath: cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd,
            branch: branch ?? undefined, session: sessionName ?? undefined,
            model: modelLine, shortModel, context, usage: formatFooterUsage(stats),
            statuses: statusText, statusGroups, statusColor, compact: settings.footer === 'compact', focus: settings.focusMode,
            style: { fg: (color: any, text: string) => theme.fg(color, text) },
          };
          const key = JSON.stringify([width, settings.padding, rows]);
          if (key === footerKey) return footerLines;
          footerLines = layoutFooter(inner, rows).map(line => gutterLine(line, width, settings.padding));
          footerKey = key;
          return footerLines;
        },
      };
    });
  });
  // Pi passes our outer wrapper back as lastComponent. Native renderers
  // expect their own Text/Container instance, not that wrapper.
  const nativeComponents = new WeakMap<Component, Component>();
  const nativeContext = (context: any) => ({
    ...context,
    lastComponent: context.lastComponent ? nativeComponents.get(context.lastComponent) : undefined,
  });
  const remember = (wrapped: Component, child: Component) => {
    nativeComponents.set(wrapped, child);
    return wrapped;
  };
  pi.registerToolRenderer((_name, next) => {
    const original = next();
    // The built-in edit tool owns a plain Box, which is safe to frame.
    // Leave other self-rendered tools (possibly interactive) untouched.
    if (!settings.enabled || !original || (original.renderShell === 'self' && _name !== 'edit')) return original;
    const childTheme = (theme: any) => _name === 'edit' ? Object.assign(Object.create(theme), {
      bg: (color: any, text: string) => ['toolPendingBg', 'toolSuccessBg', 'toolErrorBg'].includes(color) ? text : theme.bg(color, text),
    }) : theme;
    const childContext = (context: any) => ({ ...nativeContext(context), ...(_name === 'edit' ? { outputPad: 0 } : {}) });
    return {
      ...original, renderShell: 'self',
      renderCall(args, theme, context) {
        const child = original.renderCall?.(args, childTheme(theme), childContext(context)) ?? new Text(_name, 0, 0);
        const state = context.state ??= {};
        const title = titles.get(context.toolCallId) ?? toolTitle(_name, args);
        if (settings.focusMode) {
          const header = new Text(theme.fg('muted', clean(title)), 0, 0);
          return remember(gutter(header, settings.padding), child);
        }
        return remember(gutter(frame(child, title, 'top', s => {
          const status = state.workbenchBorderStatus ?? (context.isError ? settings.errorColor : context.durationMs != null ? settings.successColor : context.executionStarted ? settings.runningColor : settings.pendingColor);
          return theme.fg(status === settings.runningColor ? pulse.color(status, status === 'accent' ? 'warning' : 'accent') : status, s);
        }, false, settings), settings.padding), child);
      },
      renderResult(result, options, theme, context) {
        const child = original.renderResult?.(result, options, childTheme(theme), childContext(context)) ?? new Text(result.content.map(c => c.type === 'text' ? c.text : '[image]').join('\n'), 0, 0);
        const state = context.state ??= {};
        const label = () => {
          const elapsed = context.durationMs ?? (options.isPartial && state.startedAt != null ? Date.now() - state.startedAt : undefined);
          const timeout = context.args?.timeout;
          const timing = elapsed == null ? '' : ` · ◷ ${(elapsed / 1000).toFixed(2)}s${typeof timeout === 'number' && timeout > 0 ? `/${timeout.toFixed(1)}s` : ''}`;
          return `${options.isPartial ? 'running' : context.isError ? 'error' : 'done'}${timing}`;
        };
        state.workbenchBorderStatus = options.isPartial ? settings.runningColor : context.isError ? settings.errorColor : settings.successColor;
        if (settings.focusMode && !options.expanded && !context.isError && !options.isPartial &&
          result.content.every(c => c.type === 'text')) {
          const summary = new Text(theme.fg('success', `✓ ${label()} · expand for output`), 0, 0);
          return remember(gutter(summary, settings.padding), child);
        }
        return remember(gutter(frame(preview(child, settings.previewLines, options.expanded || context.isError, result.content?.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n') ?? '', ['bash', 'powershell'].includes(_name)), label, 'bottom', s => theme.fg(state.workbenchBorderStatus === settings.runningColor ? pulse.color(state.workbenchBorderStatus, state.workbenchBorderStatus === 'accent' ? 'warning' : 'accent') : state.workbenchBorderStatus, s), true, settings, result.content?.some((c: any) => c.type === 'text' && c.text?.trim() && c.text.trim() !== '(no output)'), () => settings.tokenUsage ? tokenUsage.label(context.toolCallId, theme) : ''), settings.padding), child);
      },
    };
  });
}
