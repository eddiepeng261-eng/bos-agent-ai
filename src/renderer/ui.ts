/**
 * Shared button recipes.
 *
 * The styles live as component classes in `src/renderer/theme/cube-foundations.css`
 * (`@layer components`). Component classes always lose to plain utilities,
 * so call sites can override single properties (`px-2.5`, `bg-transparent`,
 * `text-xs`, …) and reliably win — cascade layers, not Tailwind's utility
 * sort order, decide the outcome.
 *
 * Keep these as component classes: the previous utility-string versions
 * silently broke such overrides, because Tailwind v4 resolves conflicting
 * same-property utilities by its own sort order (roughly alphabetical), so
 * `bg-surface` beat `bg-accent` and rendered primary buttons surface-on-surface.
 */

/** Neutral bordered button (the old global `button` look). */
export const btn = "btn";

/** Cube neutral primary action (old `.new-session` / `.auth-primary` / `.tool-allow`). */
export const btnPrimary = "btn btn-primary";

/** Neutral button that turns red on hover (old `.mcp-danger`). */
export const btnDanger = "btn btn-danger";

/** Compact circular icon button (old `.icon-button`, also sidebar counters). */
export const btnIcon = "btn-icon";

/** Bare text button used across onboarding (old `.text-button`). */
export const btnText = "btn-text";

/** Large full-width Cube primary CTA (old `.primary.wide`). */
export const btnCta = "btn-cta";

/** Shared text field recipe (settings forms, dialogs, menu search boxes).
 * Component class in cube-foundations.css; call sites override with utilities. */
export const fieldInput = "field-input";

/** Streaming status label with a sweeping highlight (see styles.css).
 * Owns the text color; do not combine with a text color utility. */
export const shimmerText = "shimmer-text";

/** Explicit Cube sizes and lower-emphasis variants for new callers. */
export const btnSmall = "btn btn-sm";
export const btnLarge = "btn btn-lg";
export const btnSecondary = "btn btn-secondary";
export const btnTertiary = "btn btn-tertiary";
export const btnGhost = "btn btn-ghost";
export const btnClose = "cube-close-button";
