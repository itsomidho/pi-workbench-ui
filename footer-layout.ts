import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';

export type FooterStyle = {
  fg: (color: 'borderMuted' | 'muted' | 'dim' | 'accent' | 'warning' | 'success' | 'error', text: string) => string;
};

type FooterRows = {
  location: string;
  shortLocation: string;
  model: string;
  shortModel: string;
  context: string;
  usage: string;
  statuses: string;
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
  const fit = (text: string) => truncateToWidth(text, width);
  if (data.focus) {
    const essential = join(metric(data.context), paint('accent', data.shortModel));
    const full = join(paint('muted', data.shortLocation), essential);
    const line = visibleWidth(full) <= width ? full : visibleWidth(essential) <= width ? essential : fit(data.context);
    return [line, ...(data.statuses ? wrapTextWithAnsi(paint(data.statusColor ?? 'muted', data.statuses), width) : [])];
  }
  const rows = data.compact ? [] : [narrow && visibleWidth(data.location) > width ? fit(paint('muted', data.shortLocation)) : paint('muted', data.location)];
  const usageLine = join(metric(data.usage), metric(data.context));
  const model = paint('accent', data.model);
  if (visibleWidth(usageLine) + visibleWidth(model) + 2 <= width) {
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
  if (data.statuses) rows.push(paint(data.statusColor ?? 'muted', data.statuses));
  return rows.flatMap(row => wrapTextWithAnsi(row, width));
}
