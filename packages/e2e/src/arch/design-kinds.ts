export const DESIGN_ROOT = "apps/overlay/src/ui/";
export const DESIGN_DOOR = `${DESIGN_ROOT}index.ts`;
export const THEME_ROOT = `${DESIGN_ROOT}theme/`;
export const APPEARANCE_ROOT = "apps/overlay/src/appearance/";

const PLACE_IT = "to place it, put your own class on it or on its wrapper";

export const FIXES = {
  colour: "take a colour token, var(--ds-...)",
  "text size": "take a font token, var(--ds-text-...) and var(--ds-font...); a missing size gets a name in ui/theme/scale.css",
  radius: "take a radius token, var(--ds-radius-...)",
  shadow: "take a shadow token, var(--ds-shadow), var(--ds-edge) or a new one in ui/theme/",
  motion: "take a duration token, var(--ds-fast) or var(--ds-med)",
  "hidden size": "a raw size or time behind a custom property is still raw; point the property at a token, var(--ds-...)",
  token: `tokens are set only in ${THEME_ROOT}, ${DESIGN_ROOT}tokens.css and ${APPEARANCE_ROOT}; use the token, do not redefine it`,
  control: `style the control in ${DESIGN_ROOT}, not from a feature; ${PLACE_IT}`,
  "part of ui": `call the component (or give it an option) instead of using or restyling its ds-* and dd-* parts; ${PLACE_IT}`,
  element: "call the component (button, dropdown, textField, toggle, segments...) instead of building the control",
  "inline look": "move the look to a class with tokens; code sets only geometry and live data",
  "stray css": `css of a component lives in ${DESIGN_ROOT}<name>/<name>.css, nowhere else in ui/; ${THEME_ROOT} holds only tokens (--ds-...)`,
  door: `import the design system through ${DESIGN_DOOR}, and a neighbour component through its <name>.ts`,
  upward: "the design system knows no feature; pass what it needs as an option",
} as const;
export type DesignKind = keyof typeof FIXES;

export interface DesignFinding {
  path: string;
  kind: DesignKind;
  line: number;
  what: string;
}

export const CONTROLS: ReadonlySet<string> = new Set(["button", "select", "input", "textarea", "option", "datalist", "dialog"]);
const CONTROL_ROLE = /(?:^|\s)(?:button|switch|checkbox|radio|slider|combobox|listbox|option|menuitem(?:radio|checkbox)?|tab|textbox)(?!\S)/i;
export const isControlRole = (role: string): boolean => CONTROL_ROLE.test(role);

export const lineAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;
export const short = (what: string): string => what.trim().replace(/\s+/g, " ").slice(0, 90);
export const blank = (text: string): string => text.replace(/[^\n]/g, " ");
export const shifted = (findings: readonly DesignFinding[], lines: number): DesignFinding[] => findings.map((f) => ({ ...f, line: f.line + lines }));
export const TOKEN = /^--(?:ds|dd|ui)-/;
export const setsTokens = (path: string): boolean => path.startsWith(DESIGN_ROOT) || path.startsWith(APPEARANCE_ROOT);
