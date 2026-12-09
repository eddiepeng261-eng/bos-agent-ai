const chineseUnits = [
  { divisor: 10_000, suffix: "万" },
  { divisor: 10_000_000, suffix: "千万" },
  { divisor: 100_000_000, suffix: "亿" },
  { divisor: 1_000_000_000_000, suffix: "万亿" },
] as const;

/** Presentation only: the stored count and the accessible exact value stay intact. */
export function formatTokens(value: number, locale: string): string {
  if (!locale.toLowerCase().startsWith("zh")) {
    return new Intl.NumberFormat(locale, {
      notation: "compact",
      maximumFractionDigits: 2,
    }).format(value);
  }
  let divisor = 1;
  let suffix = "";
  for (const unit of chineseUnits) {
    // Promote before formatting so 9,999,999 becomes 1千万 rather than 1,000万.
    const rounded = Math.round((value * 100) / divisor) / 100;
    if (rounded < unit.divisor / divisor) break;
    divisor = unit.divisor;
    suffix = unit.suffix;
  }
  return (
    new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
      value / divisor,
    ) + suffix
  );
}
