/** Original 16 × 16 Figma vectors, shared by both picker panels. */
export function ModelPickerIcon({
  name,
  work = false,
}: {
  work?: boolean;
  name:
    | "search"
    | "clear"
    | "effort-reset"
    | "effort-chevron"
    | "reset"
    | "model-chevron"
    | "check"
    | "check-single"
    | "chevron-up"
    | "chevron-down";
}) {
  const size = work && name === "clear" ? 26.6667 : 16;
  const asset =
    work && name === "model-chevron"
      ? "chevron-right"
      : work && name === "check-single"
        ? "check"
        : name;
  return (
    <img
      className={`model-picker-icon model-picker-icon-${name}${work ? " model-picker-icon-work" : ""}`}
      src={`assets/model-picker/${work ? "work/" : ""}${asset}.svg`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  );
}
