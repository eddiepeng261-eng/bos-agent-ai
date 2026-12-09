const pad = (value: number) => String(value).padStart(2, "0");

function zonedParts(date: Date, timeZone: string) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  );
}

export function formatScheduledDateTime(
  value: string | number | Date,
  withSeconds = false,
  timeZone?: string,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  if (timeZone) {
    const p = zonedParts(date, timeZone);
    return `${p.year}/${p.month}/${p.day} ${p.hour}:${p.minute}${withSeconds ? `:${p.second}` : ""}`;
  }
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}${withSeconds ? `:${pad(date.getSeconds())}` : ""}`;
}

export function formatScheduledShortDateTime(
  value: string | number | Date,
  timeZone?: string,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  if (timeZone) {
    const p = zonedParts(date, timeZone);
    return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
  }
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
