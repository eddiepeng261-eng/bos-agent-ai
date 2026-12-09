/** Refresh date membership at local midnight and after clock/timezone changes.
 * The minute timer samples only the clock; unchanged dates never query SDK data. */
export function watchLocalDate(refresh: () => void): () => void {
  const key = (date: Date) =>
    [
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getTimezoneOffset(),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    ].join(":");
  let previous = new Date();
  let previousKey = key(previous);
  let midnight: ReturnType<typeof setTimeout>;
  const schedule = (now: Date) => {
    clearTimeout(midnight);
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    midnight = setTimeout(() => check(true), next.getTime() - now.getTime());
    midnight.unref?.();
  };
  const check = (atMidnight = false) => {
    const now = new Date(),
      currentKey = key(now);
    const changed = currentKey !== previousKey;
    const elapsed = now.getTime() - previous.getTime();
    previous = now;
    previousKey = currentKey;
    if (changed || atMidnight || elapsed < 0 || elapsed > 90000) schedule(now);
    if (changed) refresh();
  };
  schedule(previous);
  const clock = setInterval(check, 60000);
  clock.unref?.();
  return () => {
    clearTimeout(midnight);
    clearInterval(clock);
  };
}
