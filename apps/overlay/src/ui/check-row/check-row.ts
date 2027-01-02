import { pressRow } from "../press-row/press-row.js";

export interface CheckRowOptions {
  title: string;
  sub?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  attrs?: Readonly<Record<string, string>>;
}

export function checkRow({ title, sub, checked, disabled = false, onChange, attrs }: CheckRowOptions): HTMLButtonElement {
  let isOn = checked;
  const row = pressRow({
    title, sub, mark: true, attrs: { ...attrs, role: "checkbox", ...(disabled ? { "aria-disabled": "true" } : {}) },
    onClick: () => {
      if (disabled) return;
      isOn = !isOn;
      show();
      onChange(isOn);
    },
  });
  const show = (): void => row.setAttribute("aria-checked", String(isOn));
  show();
  return row;
}
