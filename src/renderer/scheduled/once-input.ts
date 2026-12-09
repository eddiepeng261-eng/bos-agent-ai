/** Conversion between a one-off ISO instant and the local `datetime-local` input. */

export function formatLocalOnce(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseLocalOnce(value: string): string {
  const match = value
    .trim()
    .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T ](\d{1,2}):(\d{2})$/);
  if (!match) return "";
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText),
    month = Number(monthText),
    day = Number(dayText),
    hour = Number(hourText),
    minute = Number(minuteText);
  const date = new Date(year, month - 1, day, hour, minute);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  )
    return "";
  return date.toISOString();
}
