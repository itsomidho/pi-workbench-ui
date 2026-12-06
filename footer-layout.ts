import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';

type FooterRows = {
  location: string;
  shortLocation: string;
  model: string;
  shortModel: string;
  context: string;
  usage: string;
  statuses: string;
  compact: boolean;
  focus?: boolean;
};

// Keep the existing detailed view wherever it fits. On narrow terminals,
// avoid wrapping secondary metrics into extra rows above the input.
export function layoutFooter(width: number, data: FooterRows): string[] {
  if (width <= 0) return [''];
  const narrow = width < 60;
  const fit = (text: string) => truncateToWidth(text, width);
  if (data.focus) {
    const essential = `${data.context} · ${data.shortModel}`;
    const full = `${data.shortLocation} · ${essential}`;
    const line = visibleWidth(full) <= width ? full : visibleWidth(essential) <= width ? essential : fit(data.context);
    return [line, ...(data.statuses ? wrapTextWithAnsi(data.statuses, width) : [])];
  }
  const rows = data.compact ? [] : [narrow && visibleWidth(data.location) > width ? fit(data.shortLocation) : data.location];
  const usageLine = `${data.usage} ${data.context}`;
  if (visibleWidth(usageLine) + visibleWidth(data.model) + 2 <= width) {
    rows.push(usageLine + ' '.repeat(width - visibleWidth(usageLine) - visibleWidth(data.model)) + data.model);
  } else if (narrow) {
    rows.push(fit(visibleWidth(data.model) <= width ? data.model : data.shortModel));
    // Treat each metric as an atomic field: don't split an exact partial
    // total or a placeholder across rows. Cache details have lowest priority.
    let summary = fit(data.context);
    const fields = data.usage.split(' ');
    for (const field of [...fields.filter(value => /^[↑↓$]/.test(value)), ...fields.filter(value => !/^[↑↓$]/.test(value))]) {
      if (visibleWidth(`${summary} ${field}`) <= width) summary += ` ${field}`;
    }
    rows.push(summary);
  } else {
    rows.push(data.model, usageLine);
  }
  if (data.statuses) rows.push(data.statuses);
  return rows.flatMap(row => wrapTextWithAnsi(row, width));
}
