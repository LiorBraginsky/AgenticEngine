import { button, icon } from "../ui/index.js";
import { h, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";

export interface MacUse {
  bytes: number;
  unfinished: boolean;
  downloading: boolean;
  kept: boolean;
}

export interface MacRow {
  draw(listed: boolean): HTMLElement;
  use(next: MacUse): void;
}

export const sizeOf = (bytes: number): string => (bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

function noteOf({ bytes, unfinished, downloading, kept }: MacUse, listed: boolean): string {
  if (downloading) return "Downloading a model";
  if (unfinished) return `An unfinished download takes ${sizeOf(bytes)}`;
  if (bytes > 0) return `Downloaded models take ${sizeOf(bytes)}`;
  if (kept) return "A download did not finish";
  return listed ? "Free and private. No key needed" : "Free and private. Nothing downloaded by Engine";
}

export function createMacRow(): MacRow {
  let used: MacUse = { bytes: 0, unfinished: false, downloading: false, kept: false };
  let show = (): void => {};
  return {
    draw(listed) {
      const name = nameOf("mac-models");
      const note = h("span", { className: "hint" });
      const press = button("", { attrs: { name: "mac-models" } });
      show = () => {
        const manage = listed || used.kept;
        const text = manage ? "Manage" : "Set up";
        note.textContent = noteOf(used, listed);
        press.textContent = text;
        press.setAttribute("aria-label", `${text}: ${name}`);
        press.dataset["manage"] = manage ? "mac-models" : "setup";
        press.dataset["open"] = "local";
      };
      show();
      return setting("mac-models", h("div", { className: "field sv-row", attrs: { "data-service": name } }, [
        h("span", { className: "ml-logo" }, [icon("laptop", 20)]),
        h("span", { className: "field-text" }, [h("span", { className: "field-label", text: name }), note]),
        press,
      ]));
    },
    use(next) {
      used = next;
      show();
    },
  };
}
