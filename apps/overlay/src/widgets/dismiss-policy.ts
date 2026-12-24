export type RenderMode =
  | "text"
  | "app"
  | "picker"
  | "loader"
  | "error"
  | "timeout"
  | "cancelled"
  | "confirmation";

export type DismissPolicy =
  | { kind: "persist" }
  | { kind: "until-replaced" }
  | { kind: "timed"; ms: number };

export function dismissPolicy(mode: RenderMode): DismissPolicy {
  switch (mode) {
    case "text":
      return { kind: "persist" };
    case "app":
      return { kind: "persist" };
    case "picker":
      return { kind: "persist" };
    case "loader":
      return { kind: "until-replaced" };
    case "error":
      return { kind: "timed", ms: 2000 };
    case "timeout":
      return { kind: "timed", ms: 2500 };
    case "cancelled":
      return { kind: "timed", ms: 1200 };
    case "confirmation":
      return { kind: "timed", ms: 1200 };
  }
}

export function isContent(mode: RenderMode | undefined): mode is "text" | "app" {
  return mode !== undefined && mode !== "picker" && dismissPolicy(mode).kind === "persist";
}

export function isPassing(mode: RenderMode | undefined): boolean {
  return mode === "error" || mode === "timeout";
}
