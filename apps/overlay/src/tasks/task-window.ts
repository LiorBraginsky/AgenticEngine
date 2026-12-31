import { background } from "../lifecycle/background.js";
import { button, el, freeText, iconButton } from "../ui/index.js";
import type { TaskAis } from "./ais.js";
import type { TasksApi } from "./api.js";
import type { FoldedGroups } from "./list.js";
import type { AiChoice } from "./other-ais.js";
import { createTasksPanel } from "./panel.js";
import { lineText } from "./words.js";

export interface TaskWindowDeps {
  root: HTMLElement;
  taskId: string;
  api: TasksApi;
  folded: FoldedGroups;
  ais: TaskAis;
  otherAis(): Promise<AiChoice[] | undefined>;
  openLink(url: string): void;
  copy(text: string): void;
  onAnswered(): void;
  openInPalette(): void;
  close(): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface TaskWindow {
  readonly ready: Promise<void>;
  refresh(): Promise<void>;
  focus(): void;
}

export function createTaskWindow({ root, taskId, openInPalette, close, ...deps }: TaskWindowDeps): TaskWindow {
  let shown: () => void = () => {};
  const ready = new Promise<void>((resolve) => { shown = resolve; });
  const title = freeText(el("h1", "tk-heading", ["Task"]));
  const x = iconButton("x", "Close", { size: "small", className: "tk-close", onClick: leave });
  const field = freeText(el("input", "tk-field"));
  field.type = "text";
  field.placeholder = "Add something to this task…";
  field.setAttribute("aria-label", field.placeholder);
  const said = el("p", "tk-announced");
  said.setAttribute("role", "status");

  const panel = createTasksPanel({
    ...deps,
    openSettings: undefined,
    footButtons: () => [button("Open in palette", { onClick: openInPalette })],
  });

  function leave(): void {
    panel.pause();
    close();
  }
  field.addEventListener("keydown", (e) => {
    if (e.isComposing || e.key !== "Enter") return;
    e.preventDefault();
    const text = field.value;
    background(panel.enter(text).then((sent) => { if (sent && field.value === text) field.value = ""; }), "tasks/task-window");
  });

  root.replaceChildren(said, el("div", "tk-card tk-one", [el("header", "tk-top", [title, x]), panel.element, field, panel.footer]));
  panel.open(taskId, {
    moved: () => { if (!panel.inThread()) leave(); },
    gone: leave,
    focusLost: () => field.focus(),
    say: (text) => { said.textContent = text; },
    escape: () => field.focus(),
    chose: () => {},
    painted: (task) => {
      title.textContent = lineText(task.title);
      document.title = lineText(task.title);
      shown();
    },
  });

  background(panel.refresh().finally(shown), "tasks/task-window");

  return {
    ready,
    refresh: panel.refresh,
    focus() {
      panel.resume();
      field.focus();
    },
  };
}
