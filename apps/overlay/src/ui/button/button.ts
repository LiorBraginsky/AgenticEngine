import { el } from "../dom/dom.js";
import { icon, type IconName } from "../icon/icon.js";

interface PressOptions {
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  attrs?: Readonly<Record<string, string>>;
}

interface BoxLook {
  kind?: "normal" | "primary" | "danger" | "connect";
  size?: "regular" | "small";
}

interface PlainLook {
  kind: "plain";
  tight?: boolean;
}

interface LinkLook {
  kind: "link";
  size?: "regular" | "small";
  tone?: "accent" | "quiet" | "danger";
  inText?: boolean;
}

type ButtonLook = BoxLook | PlainLook | LinkLook;
export type ButtonKind = NonNullable<ButtonLook["kind"]>;
export type ButtonOptions = PressOptions & ButtonLook & { icon?: IconName };

const TONES = { accent: "", quiet: "ds-btn-quiet", danger: "ds-btn-bad" } as const;

const boxSize = ({ size }: BoxLook): string[] => (size === "small" ? ["ds-btn-compact"] : []);

function classesOf(look: ButtonLook): string[] {
  switch (look.kind) {
    case undefined:
    case "normal":
      return boxSize(look);
    case "plain":
      return ["ds-btn-plain", look.tight === true ? "ds-btn-tight" : ""];
    case "link":
      return ["ds-btn-link", look.inText === true ? "ds-btn-in-text" : "", look.size === "small" ? "ds-btn-small" : "", TONES[look.tone ?? "accent"]];
    default:
      return [`ds-btn-${look.kind}`, ...boxSize(look)];
  }
}

function press(classes: readonly string[], children: (Node | string | null)[], { onClick, disabled = false, className = "", attrs = {} }: PressOptions): HTMLButtonElement {
  const b = el("button", ["ds-btn", ...classes, className].filter((c) => c !== "").join(" "), children);
  b.type = "button";
  b.disabled = disabled;
  for (const [name, value] of Object.entries(attrs)) b.setAttribute(name, value);
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

export function button(label: string, opts: ButtonOptions = {}): HTMLButtonElement {
  return press(classesOf(opts), [opts.icon ? icon(opts.icon, 13) : null, label], opts);
}

export function iconButton(name: IconName, label: string, { size = "regular", ...opts }: PressOptions & { size?: "regular" | "small" } = {}): HTMLButtonElement {
  if (label.trim() === "") throw new Error(`the ${name} icon button needs a label`);
  const b = press(["ds-btn-icon", size === "small" ? "ds-btn-compact" : ""], [icon(name, size === "small" ? 12 : 14)], opts);
  b.setAttribute("aria-label", label);
  return b;
}
