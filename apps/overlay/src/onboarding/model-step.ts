import type { SettingsApiDeps } from "../settings/api.js";
import { CUSTOM_ENDPOINT, mountProviderSetup, optionFor, setupOptions, type ProviderSetup, type SetupChoice, type SetupOption } from "../settings/provider-setup.js";
import { button, icon } from "../ui/ds.js";
import type { SettingsView } from "../settings/types.js";
import { background } from "../lifecycle/background.js";

export interface ModelStepDeps {
  api: () => Promise<SettingsApiDeps>;
  redraw: (focus?: string) => void;
  onDone: () => void;
  onResize?: () => void;
}

export interface ModelStep {
  render(body: HTMLElement): void;
  canNext(): boolean;
  next(): boolean;
  back(): boolean;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/;

function mark(o: SetupOption): Element {
  if (o.choice === "local" || o.choice === CUSTOM_ENDPOINT) {
    const i = icon(o.choice === "local" ? "laptop" : "plug", 22);
    i.classList.add("ob-logo");
    return i;
  }
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ob-logo");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "22");
  svg.setAttribute("height", "22");
  svg.setAttribute("aria-hidden", "true");
  if (o.logo !== undefined && PATH_DATA.test(o.logo)) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", o.logo);
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
  }
  return svg;
}

type Stage = "tiles" | "setup" | "summary";

export function createModelStep(deps: ModelStepDeps): ModelStep {
  const flow = el("div", "ob-flow");
  let setup: ProviderSetup | undefined;
  let mounting = false;
  let view: SettingsView | null = null;
  let stage: Stage = "tiles";
  let picked: SetupChoice | undefined;
  let title = "";
  let saved = false;
  let restart = false;
  let destroyed = false;

  const nextFocus = (): string | undefined => {
    switch (setup?.screen()) {
      case "key":
      case "custom":
        return ".ob-flow input";
      case "remote":
        return flow.querySelector('input[type="search"]') !== null ? '.ob-flow input[type="search"]' : ".ob-next";
      case "ways":
        return ".ob-flow .qs-choice:not(:disabled)";
      case "working":
      case "local-checking":
        return undefined;
      default:
        return ".ob-next";
    }
  };

  const mount = async (): Promise<void> => {
    if (setup !== undefined || mounting) return;
    mounting = true;
    const api = await deps.api();
    mounting = false;
    if (destroyed) return;
    const mounted = mountProviderSetup(flow, {
      api,
      embedded: true,
      onRender: () => deps.onResize?.(),
      onScreen: () => {
        if (stage === "setup" && setup !== undefined) deps.redraw(nextFocus());
      },
      onView: (v) => {
        view = v;
        if (stage !== "setup") deps.redraw();
      },
      onDone: (r) => {
        saved = true;
        restart = r.restartRequired;
        if (!restart) {
          leaveSetup("summary");
          deps.onDone();
        }
      },
    });
    setup = mounted;
    if (stage === "setup" && picked !== undefined && !mounted.open(picked)) {
      leaveSetup("tiles");
      deps.redraw();
    }
  };

  const leaveSetup = (to: Stage): void => {
    stage = to;
    picked = undefined;
    setup?.reset();
  };

  const pick = (choice: SetupChoice): void => {
    picked = choice;
    deps.redraw(`.ob-prov[data-choice="${choice}"]`);
  };

  const optionOf = (choice: SetupChoice | undefined): SetupOption | undefined => optionFor(view, choice);
  const inUse = (): SetupOption | undefined => setupOptions(view).find((o) => o.inUse);

  const setupTitle = (): string => {
    const name = optionOf(picked)?.name ?? "";
    switch (setup?.screen()) {
      case "ways":
      case "key":
      case "sign-in":
        return `Connect ${name}`;
      case "custom":
        return "Connect your server";
      case "local":
      case "local-checking":
        return "Pick a model for this Mac";
      case "remote":
        return "Pick a model";
      default:
        return title !== "" ? title : `Connect ${name}`;
    }
  };

  const link = (text: string, action: string, onClick: () => void): HTMLElement => {
    const b = button(text, { onClick });
    b.dataset["action"] = action;
    return b;
  };

  const summary = (body: HTMLElement, used: SetupOption): void => {
    const model = setup?.modelName() ?? "";
    body.append(el("h1", "ob-title", `I think with ${model !== "" ? model : used.name}`), el("p", "ob-text", "You can switch any time, here or in Settings."));
    const card = el("div", "ob-used");
    const text = el("span", "ob-tile-text");
    const way = used.ways?.find((w) => w.inUse);
    const service = way?.choice ?? used.choice;
    const how = used.choice === "local" ? "Runs on this Mac" : keySaved(service) ? "Key in your macOS Keychain" : (way?.name ?? used.note);
    text.append(el("span", "ob-tile-name", used.name), el("span", "ob-vkind", how));
    card.append(mark(used), text);
    if (restart) body.append(el("p", "ob-text ob-problem", "Engine could not switch yet: quit it from the menu bar icon and open it again."));
    const actions = el("div", "ob-usedacts");
    actions.append(
      link("Change model", "change-model", () => start(service)),
      link("Use another service", "change-service", () => {
        stage = "tiles";
        deps.redraw();
      }),
    );
    body.append(card, actions);
  };

  const keySaved = (choice: SetupChoice): boolean =>
    view?.status.keys.some((k) => (k.provider === choice || k.provider === `compat:${choice}`) && k.state === "present") === true;

  const start = (choice: SetupChoice): void => {
    picked = choice;
    stage = "setup";
    title = "";
    if (setup !== undefined && !setup.open(choice)) leaveSetup("tiles");
    deps.redraw(nextFocus());
  };

  const tiles = (body: HTMLElement): void => {
    body.append(
      el("h1", "ob-title", "Who should do my thinking?"),
      el("p", "ob-text", view !== null && inUse() === undefined ? "Pick one. Until you do, I can't answer. You can also add it later in Settings." : "Pick one. You can switch any time in Settings."),
    );
    const options = setupOptions(view);
    const grid = el("div", "ob-tiles ob-provs");
    grid.setAttribute("role", "radiogroup");
    grid.setAttribute("aria-label", "Who should do my thinking?");
    const usable = options.filter((o) => !o.disabled);
    options.forEach((o) => {
      const b = el("button", "ob-prov");
      b.type = "button";
      b.dataset["choice"] = o.choice;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(o.choice === picked));
      b.disabled = o.disabled;
      b.tabIndex = o.choice === (picked ?? usable[0]?.choice) ? 0 : -1;
      b.appendChild(mark(o));
      const text = el("span", "ob-tile-text");
      const model = o.inUse ? (setup?.modelName() ?? "") : "";
      text.append(el("span", "ob-tile-name", o.name), el("span", "ob-vkind", !o.inUse ? o.note : model !== "" ? `Using ${model}` : "In use"));
      b.appendChild(text);
      if (o.inUse) {
        const check = icon("check", 15);
        check.classList.add("ob-inuse");
        b.appendChild(check);
      }
      b.addEventListener("click", () => pick(o.choice));
      b.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
        const at = usable.findIndex((u) => u.choice === o.choice);
        if (d === 0 || at < 0) return;
        e.preventDefault();
        const next = usable[(at + d + usable.length) % usable.length];
        if (next !== undefined) pick(next.choice);
      });
      grid.appendChild(b);
    });
    body.append(grid);
  };

  return {
    render(body): void {
      const used = inUse();
      if (stage === "setup") {
        title = setupTitle();
        body.append(el("h1", "ob-title", title), flow);
      } else if (stage === "summary" && used !== undefined) summary(body, used);
      else {
        if (view !== null) stage = "tiles";
        tiles(body);
      }
      if (setup === undefined) background(mount(), "onboarding/model-step");
      else if (view === null) setup.refresh();
    },
    canNext: () => stage !== "setup" || setup?.screen() === "done" || setup?.canSubmit() === true,
    next(): boolean {
      if (stage === "tiles" && picked !== undefined) {
        start(picked);
        return true;
      }
      if (stage !== "setup") return false;
      if (setup?.screen() === "done") {
        leaveSetup("summary");
        return false;
      }
      setup?.submit();
      return true;
    },
    back(): boolean {
      if (stage === "setup") {
        if (setup?.back() === true) return true;
        if (setup?.busy() !== true) {
          leaveSetup(saved ? "summary" : "tiles");
          deps.redraw(".ob-next");
        }
        return true;
      }
      if (stage === "tiles" && saved && inUse() !== undefined) {
        picked = undefined;
        stage = "summary";
        deps.redraw(".ob-next");
        return true;
      }
      return false;
    },
    destroy(): void {
      destroyed = true;
      setup?.destroy();
    },
  };
}
