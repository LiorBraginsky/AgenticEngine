import type { AllowedFolder, AllowedFoldersReply } from "@agentic/contracts";
import { parseReply } from "@agentic/daemon-client";
import { background } from "../lifecycle/background.js";
import { jsonOf } from "../tasks/api.js";
import { nameText } from "../tasks/words.js";
import { button } from "../ui/ds.js";
import { clientOf, reached, timeoutOf, type SettingsApiDeps } from "./api.js";
import { field, h, heading, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";

const ABOUT = "Tasks may read, change and delete files here and run commands. You added each one with “Always allow”.";
const NONE = "None yet. “Always allow” on a task’s question about a folder adds it here.";
const NOT_READ = "I couldn’t read the list.";
const NOT_REMOVED = "Not removed. Try again.";

type Loaded = { kind: "ok"; folders: readonly AllowedFolder[] } | { kind: "off" } | { kind: "failed" };

async function toFolders(id: "tasks.folders" | "tasks.folders-remove", res: Response | null): Promise<Loaded> {
  if (res?.status === 404) return { kind: "off" };
  if (res?.ok !== true) return { kind: "failed" };
  const read = parseReply(id, res.status, await jsonOf(res));
  return read.ok ? { kind: "ok", folders: (read.data as AllowedFoldersReply).folders } : { kind: "failed" };
}

export interface TaskFoldersPanel {
  refresh(): Promise<void>;
}

export function mountTaskFolders(root: HTMLElement, api: SettingsApiDeps): TaskFoldersPanel {
  const about = h("p", { className: "hint" });
  const list = h("div", { attrs: { role: "list" } });
  const said = h("p", { className: "hint", attrs: { role: "status", tabindex: "-1" } });
  let latest = 0;
  let removing = false;
  let shown = "";
  root.replaceChildren(setting("task-folders", h("div", {}, [heading(nameOf("task-folders")), h("div", { className: "card-body" }, [about, list, said])])));

  function rowOf(folder: AllowedFolder, index: number): HTMLElement {
    const path = nameText(folder.path);
    const name = path.split("/").at(-1) || path;
    const remove = button("Remove", { kind: "danger", onClick: () => background(removeFolder(folder, index), "settings/task-folders") });
    remove.setAttribute("aria-label", `Remove: ${path}`);
    const row = field(name, remove, folder.internet ? `${path} · Commands may use the internet` : path);
    row.setAttribute("role", "listitem");
    return row;
  }

  function draw(folders: readonly AllowedFolder[]): void {
    shown = JSON.stringify(folders);
    about.textContent = folders.length === 0 ? NONE : ABOUT;
    list.replaceChildren(...folders.map(rowOf));
    said.textContent = "";
  }

  async function removeFolder(folder: AllowedFolder, index: number): Promise<void> {
    latest += 1;
    removing = true;
    const buttons = [...list.querySelectorAll("button")];
    for (const b of buttons) b.disabled = true;
    const result = await toFolders("tasks.folders-remove", reached(await clientOf(api).send("tasks.folders-remove", { body: { id: folder.id } }, timeoutOf(api))));
    removing = false;
    if (result.kind !== "ok") {
      for (const b of buttons) b.disabled = false;
      said.textContent = NOT_REMOVED;
      buttons[index]?.focus({ preventScroll: true });
      return;
    }
    draw(result.folders);
    said.textContent = `Removed: ${nameText(folder.path)}. What is already running or allowed in another way can still use it.`;
    const left = list.querySelectorAll("button");
    (left[Math.min(index, left.length - 1)] ?? said).focus({ preventScroll: true });
  }

  return {
    async refresh() {
      if (removing) return;
      const mine = ++latest;
      const result = await toFolders("tasks.folders", reached(await clientOf(api).send("tasks.folders", undefined, timeoutOf(api))));
      if (mine !== latest) return;
      root.hidden = result.kind === "off";
      if (result.kind === "ok") return JSON.stringify(result.folders) === shown ? undefined : draw(result.folders);
      shown = "";
      about.textContent = "";
      list.replaceChildren();
      said.replaceChildren(NOT_READ, " ", button("Try again", { onClick: () => background(this.refresh(), "settings/task-folders") }));
    },
  };
}
