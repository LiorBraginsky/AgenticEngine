import type { TaskMode, TaskModeReply, TaskModeRequest } from "@agentic/contracts";
import { parseReply } from "@agentic/daemon-client";
import { background } from "../lifecycle/background.js";
import { createTasksApi, jsonOf } from "../tasks/api.js";
import { clientOf, reached, timeoutOf, type SettingsApiDeps } from "./api.js";
import { button } from "../ui/ds.js";
import { h, heading, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";

type Choice = TaskModeRequest["mode"];

const CHOICES: readonly { mode: Choice; label: string; about: string }[] = [
  { mode: "manual", label: "Manual", about: "Asks before every change and command." },
  { mode: "auto", label: "Auto", about: "Works alone in folders you allowed. Can change and delete files there." },
  { mode: "bypass", label: "Bypass", about: "Runs without protection and doesn’t ask, except for tools set to Ask first and requests that came from outside text." },
];
const WARNING = "Tasks will run commands as you, without a sandbox and without asking. They can read your keys, change any file and send data anywhere. A program started in Bypass can keep running after you switch back, and could turn Bypass on again.";
const NOT_SAVED = "Not saved. Try again.";

export interface TasksModePanel {
  refresh(): Promise<void>;
}

async function saveMode(api: SettingsApiDeps, mode: Choice): Promise<TaskModeReply | undefined> {
  const res = reached(await clientOf(api).send("tasks.mode", { body: mode === "bypass" ? { mode, confirm: true } : { mode } }, timeoutOf(api)));
  if (res?.ok !== true) return undefined;
  const read = parseReply("tasks.mode", res.status, await jsonOf(res));
  return read.ok ? (read.data as TaskModeReply) : undefined;
}

function startsAlone(folders: number): string {
  if (folders === 0) return "";
  return `Tasks now work without asking in ${folders} ${folders === 1 ? "folder" : "folders"} you allowed.`;
}

export function mountTasksMode(root: HTMLElement, api: SettingsApiDeps, more: readonly HTMLElement[] = []): TasksModePanel {
  let shown: TaskMode | undefined;
  let wanted: Choice | undefined;
  let saving = false;
  let latest = 0;

  const said = h("p", { className: "hint tasks-said", attrs: { role: "status" } });
  const warning = h("div", { className: "tasks-warning", attrs: { role: "group", "aria-label": "Turn on Bypass?" } });
  const inputs = CHOICES.map(({ mode }) => {
    const input = h("input", { attrs: { type: "radio", name: "tasks-mode", value: mode, "aria-labelledby": `tasks-${mode}`, "aria-describedby": `tasks-${mode}-help` } });
    input.addEventListener("change", () => picked(mode));
    return input;
  });
  const head = heading(nameOf("task-mode"));
  const choices = h("div", { attrs: { role: "radiogroup", "aria-labelledby": head.querySelector("h2")?.id ?? "" } },
    CHOICES.map(({ mode, label, about }, i) => h("label", { className: "tasks-choice" }, [
      inputs[i] ?? null,
      h("span", { className: "field-text" }, [
        h("span", { className: "field-label", text: label, attrs: { id: `tasks-${mode}` } }),
        h("span", { className: "hint", text: about, attrs: { id: `tasks-${mode}-help` } }),
      ]),
    ])));
  root.replaceChildren(
    setting("task-mode", h("div", {}, [head, choices, warning, said])),
    ...more,
  );

  function picked(mode: Choice): void {
    warning.replaceChildren();
    if (mode === "bypass" && shown !== "bypass") return warn();
    background(choose(mode), "settings/tasks-mode");
  }

  function warn(): void {
    if (shown !== undefined) show(shown);
    const close = (): void => {
      warning.replaceChildren();
      inputs.find((input) => input.checked)?.focus();
    };
    const keep = button(shown === "manual" ? "Keep Manual" : "Keep Auto", { kind: "primary", onClick: close });
    const turnOn = button("Turn on Bypass", { onClick: () => {
      close();
      background(choose("bypass"), "settings/tasks-mode");
    } });
    warning.replaceChildren(h("h3", { text: "Turn on Bypass?" }), h("p", { className: "warn", text: WARNING }), h("div", { className: "row" }, [keep, turnOn]));
    say("");
    keep.focus();
  }

  function say(text: string): void {
    said.textContent = text;
  }

  function show(mode: TaskMode | undefined): void {
    shown = mode;
    for (const input of inputs) input.checked = input.value === mode;
  }

  async function load(): Promise<boolean> {
    const mine = ++latest;
    const loaded = await createTasksApi(api).load();
    if (mine !== latest || loaded.kind === "unreachable") return false;
    root.hidden = loaded.kind === "off";
    if (loaded.kind === "ok") show(loaded.reply.mode);
    return true;
  }

  async function choose(mode: Choice): Promise<void> {
    wanted = mode;
    if (saving) return;
    saving = true;
    const before = shown;
    say("");
    while (wanted !== undefined) {
      const next: Choice = wanted;
      wanted = undefined;
      latest += 1;
      const saved = await saveMode(api, next);
      latest += 1;
      if (wanted !== undefined) {
        if (saved !== undefined) shown = saved.mode;
        continue;
      }
      if (saved !== undefined) {
        show(saved.mode);
        say(before !== "auto" && saved.mode === "auto" ? startsAlone(saved.allowedFolders) : "");
        continue;
      }
      const known = await load();
      if (wanted !== undefined) continue;
      show(known ? shown : undefined);
      say(known && shown === next ? "" : NOT_SAVED);
    }
    saving = false;
  }

  return {
    async refresh() {
      if (saving) return;
      const before = shown;
      if (await load() && shown !== before) say("");
    },
  };
}
