import type { ShellState } from "../memory-liveness.js";
import type { MemoryApiDeps } from "./memory-api.js";

export interface Section {
  open(): void;
  refresh(quiet: boolean): void;
  cover(text: string): void;
  leave(): void;
  asking(): boolean;
  dropQuestions(): void;
}

export interface SectionDeps {
  api: MemoryApiDeps;
  root: HTMLElement;
  refocus(next?: HTMLElement | null): void;
  down(state: ShellState): void;
}

const LOCKED = "🔒 Token rejected — the engine did not accept this token.";
const DOWN = "Daemon unreachable — is the engine running?";
export const REJECTED = "Action rejected by the engine — please refresh and retry.";

export const downText = (state: ShellState): string => (state === "unauthorized" ? LOCKED : DOWN);
