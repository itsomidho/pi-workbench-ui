import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';

export type FooterStyle = {
  fg: (color: 'borderMuted' | 'muted' | 'dim' | 'accent' | 'warning' | 'success' | 'error', text: string) => string;
};

type FooterRows = {
  location: string;
  shortLocation: string;
  path?: string;
  shortPath?: string;
  branch?: string;
  session?: string;
  model: string;
  shortModel: string;
  context: string;
  usage: string;
  statuses: string;
  statusGroups?: Array<{ text: string; color: 'muted' | 'dim' | 'accent' | 'warning' | 'success' | 'error'; icon?: string }>;
  statusColor?: 'muted' | 'dim' | 'accent' | 'warning' | 'success' | 'error';
  compact: boolean;
  focus?: boolean;
  style?: FooterStyle;
};

// Keep the existing detailed view wherever it fits. On narrow terminals,
// avoid wrapping secondary metrics into extra rows above the input.
export function layoutFooter(width: number, data: FooterRows): string[] {
  if (width <= 0) return [''];
  const narrow = width < 60;
  const style = data.style;
  const paint = (color: Parameters<FooterStyle['fg']>[0], text: string) => style ? style.fg(color, text) : text;
  const separator = () => style ? paint('borderMuted', ' · ') : ' · ';
  const groupSeparator = () => style ? paint('borderMuted', ' | ') : ' · ';
  const metric = (text: string) => {
    if (!style) return text;
    return text.split(/(\s+)/).map(token => {
      if (/^[↑↓]/.test(token)) return paint('accent', token);
      if (/^\$/.test(token)) return paint('success', token);
      if (/^(?:R|W|CH)/.test(token)) return paint('muted', token);
      if (/^ctx\b/.test(token)) return paint('warning', token);
      return token;
    }).join('');
  };
  const join = (...parts: string[]) => parts.filter(Boolean).join(separator());
  const joinGroups = (...parts: string[]) => parts.filter(Boolean).join(groupSeparator());
  const locationGroup = style && data.path
    ? join(`⌂ ${data.path}`, data.branch ? `⑂ ${data.branch}` : '', data.session ?? '')
    : paint('muted', data.location);
  const shortLocationGroup = style && data.path
    ? join(`⌂ ${data.shortPath ?? data.shortLocation}`, data.branch ? `⑂ ${data.branch}` : '')
    : paint('muted', data.shortLocation);
  const fit = (text: string) => truncateToWidth(text, width);
  if (data.focus) {
    const essential = join(metric(data.context), paint('accent', data.shortModel));
    const full = style && data.path
      ? joinGroups(visibleWidth(locationGroup) <= width ? locationGroup : shortLocationGroup, essential)
      : join(paint('muted', data.shortLocation), essential);
    const line = visibleWidth(full) <= width ? full : visibleWidth(essential) <= width ? essential : fit(data.context);
    return [line, ...(data.statuses ? wrapTextWithAnsi(paint(data.statusColor ?? 'muted', data.statuses), width) : [])];
  }
  let rows = data.compact ? [] : [narrow && visibleWidth(data.location) > width ? fit(style && data.path ? shortLocationGroup : paint('muted', data.shortLocation)) : locationGroup];
  const usageLine = style ? `◌ ${metric(data.usage)}${separator()}${metric(data.context)}` : join(metric(data.usage), metric(data.context));
  const model = paint('accent', style ? `◈ ${data.model}` : data.model);
  const shortModel = paint('accent', style ? `◈ ${data.shortModel}` : data.shortModel);
  const statusRows = () => {
    if (data.statusGroups?.length) return data.statusGroups.map(group => paint(group.color, `${group.icon ?? '⚙'} ${group.text}`));
    if (data.statuses) return [paint(data.statusColor ?? 'muted', data.statuses)];
    return [];
  };
  if (style && !narrow) {
    // Detailed footer: keep identity (location + model) on the first line;
    // usage/context and the status rail share the second line.
    const statuses = statusRows();
    const usageAndStatuses = joinGroups(usageLine, ...statuses);
    rows = data.compact
      ? [joinGroups(model, usageAndStatuses)]
      : [joinGroups(locationGroup, model), usageAndStatuses];
  } else if (style && narrow) {
    rows.push(fit(visibleWidth(data.model) <= width ? model : shortModel));
    // Treat each metric as an atomic field: don't split an exact partial
    // total or a placeholder across rows. Cache details have lowest priority.
    let summary = fit(metric(data.context));
    const fields = data.usage.split(' ');
    for (const field of [...fields.filter(value => /^[↑↓$]/.test(value)), ...fields.filter(value => !/^[↑↓$]/.test(value))]) {
      if (visibleWidth(`${summary} ${field}`) <= width) summary += ` ${metric(field)}`;
    }
    rows.push(summary, ...statusRows());
  } else if (visibleWidth(usageLine) + visibleWidth(model) + 2 <= width) {
    rows.push(usageLine + ' '.repeat(width - visibleWidth(usageLine) - visibleWidth(model)) + model);
  } else if (narrow) {
    rows.push(fit(visibleWidth(data.model) <= width ? model : paint('accent', data.shortModel)));
    // Treat each metric as an atomic field: don't split an exact partial
    // total or a placeholder across rows. Cache details have lowest priority.
    let summary = fit(metric(data.context));
    const fields = data.usage.split(' ');
    for (const field of [...fields.filter(value => /^[↑↓$]/.test(value)), ...fields.filter(value => !/^[↑↓$]/.test(value))]) {
      if (visibleWidth(`${summary} ${field}`) <= width) summary += ` ${metric(field)}`;
    }
    rows.push(summary);
  } else {
    rows.push(model, usageLine);
  }
  if (data.statuses && !style) rows.push(paint(data.statusColor ?? 'muted', data.statuses));
  return rows.flatMap(row => wrapTextWithAnsi(row, width));
}
