export function validPickerTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function parsePickerDateTime(value: string): {
  date: string;
  time: string;
  year: number;
  month: number;
} | null {
  const match = /^(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}:\d{2})$/.exec(value);
  if (!match || !validPickerTime(match[4])) return null;
  const year = Number(match[1]),
    month = Number(match[2]) - 1,
    day = Number(match[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  )
    return null;
  return {
    date: `${match[1]}-${match[2]}-${match[3]}`,
    time: match[4],
    year,
    month,
  };
}

export function calendarCells(
  year: number,
  month: number,
): { date: string; day: number; inMonth: boolean }[] {
  const first = new Date(0);
  first.setUTCFullYear(year, month, 1);
  const start = 1 - ((first.getUTCDay() + 6) % 7);
  const end = new Date(0);
  end.setUTCFullYear(year, month + 1, 0);
  const count = Math.max(35, Math.ceil((end.getUTCDate() + 1 - start) / 7) * 7);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(0);
    date.setUTCFullYear(year, month, start + index);
    return {
      date: date.toISOString().slice(0, 10),
      day: date.getUTCDate(),
      inMonth: date.getUTCMonth() === month,
    };
  });
}
