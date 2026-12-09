import type { InputHTMLAttributes } from "react";
import { normalizeIntervalText } from "./scheduled-view";

/**
 * Minutes field that never keeps leading zeros. The number alone cannot drive
 * the display: typing a second "0" leaves the number at 0, React sees no state
 * change and would never rewrite the text. So the text is corrected in place
 * before the change is reported.
 */
export function IntervalInput({
  value,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: number;
  onChange: (minutes: number) => void;
}) {
  return (
    <input
      {...rest}
      type="number"
      min={1}
      value={value}
      onChange={(event) => {
        const input = event.currentTarget,
          text = normalizeIntervalText(input.value);
        if (text !== input.value) input.value = text;
        onChange(text ? Number(text) : 0);
      }}
    />
  );
}
