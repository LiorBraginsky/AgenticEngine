import { applyTheme, button, dsRoot, el, group, keycaps, row, segments, sidebar, status, textField, toggle, type Theme } from "./ds.js";
import { appMark } from "./app-mark/app-mark.js";
import { appGrid, appTile } from "./app-tile/app-tile.js";
import { ask } from "./ask/ask.js";
import { barChart } from "./bar-chart/bar-chart.js";
import { dimLine } from "./dim-line/dim-line.js";
import { disclosure } from "./disclosure/disclosure.js";
import { dropdown, type DropdownOption, type DropdownOptions } from "./dropdown/dropdown.js";
import { findBar, shortList } from "./find-list/find-list.js";
import { chip } from "./chip/chip.js";
import { icon } from "./icon/icon.js";
import { jobBand, jobRow } from "./job-band/job-band.js";
import { letterMark } from "./letter-mark/letter-mark.js";
import { boxLine, lineGroup } from "./line-group/line-group.js";
import { longText } from "./long-text/long-text.js";
import { notification } from "./notification/notification.js";
import { showPageTitle } from "./page-title/page-title.js";
import { checkRow } from "./check-row/check-row.js";
import { pressRow, pressWith } from "./press-row/press-row.js";
import { sayList } from "./say-list/say-list.js";
import { tooltip } from "./tooltip/tooltip.js";

const SECTIONS = [
  { id: "general", label: "General", icon: "gear" },
  { id: "model", label: "Model", icon: "brain" },
  { id: "voice", label: "Voice", icon: "mic" },
  { id: "appearance", label: "Appearance", icon: "eye" },
  { id: "connectors", label: "Connectors", icon: "plug" },
  { id: "privacy", label: "Privacy", icon: "lock" },
  { id: "advanced", label: "Advanced", icon: "sliders" },
  { id: "about", label: "About", icon: "info" },
] as const;

const LANGUAGE_CODES = ["ar", "bg", "cs", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "hu", "it", "ja", "ko", "nl", "pl", "pt", "ro", "sv", "th", "tr", "uk", "vi", "zh"];
const nameIn = (lang: string, code: string): string => new Intl.DisplayNames([lang], { type: "language" }).of(code) ?? code;
const LANGUAGES: readonly DropdownOption[] = LANGUAGE_CODES
  .map((code) => ({ value: code, label: nameIn("en", code), ...(code === "en" ? {} : { aside: nameIn(code, code), lang: code }) }))
  .sort((a, b) => a.label.localeCompare(b.label));

function dropdownRow(sub: string, opts: Omit<DropdownOptions, "onChange">): HTMLElement {
  return row({ label: opts.label, sub, control: dropdown({ ...opts, onChange: () => undefined }).el });
}

function dropdowns(): HTMLElement {
  return group({ title: "Dropdowns" }, [
    dropdownRow("Short list", { label: "Permission", value: "ask", groups: [{ options: [{ value: "default", label: "Default" }, { value: "auto", label: "Always allow" }, { value: "ask", label: "Ask first" }, { value: "off", label: "Off" }] }] }),
    dropdownRow("Long list with search", { label: "Reply language", value: "en", groups: [{ options: [{ value: "auto", label: "Same as I speak" }] }, { options: LANGUAGES }] }),
    dropdownRow("Second text, groups and an action", {
      label: "Memory model",
      value: "haiku",
      groups: [
        { options: [{ value: "same", label: "Same as talking", note: "Claude Sonnet 5.6" }] },
        { name: "My models", options: [
          { value: "haiku", label: "Claude Haiku 5.5", note: "Fast and cheap" },
          { value: "local", label: "Local (Ollama)", note: "Free", aside: "8.1 GB" },
          { value: "off", label: "Claude Opus 5.6", note: "No key yet", disabled: true },
        ] },
      ],
      action: { label: "Add or remove models…", onSelect: () => undefined },
    }),
    dropdownRow("Small, with icons", { label: "Input", size: "small", value: "voice", groups: [{ options: [{ value: "voice", label: "Voice", lead: "mic" }, { value: "typing", label: "Typing", lead: "keyboard" }] }] }),
    dropdownRow("Disabled", { label: "Server", disabled: true, value: "none", groups: [{ options: [{ value: "none", label: "No servers" }] }] }),
  ]);
}

function listIn(title: string, density: "compact" | "roomy"): HTMLElement {
  const list = group({ title }, [
    pressRow({ title: "Opens a page", sub: "What is on it", aside: icon("next", 14) }),
    pressRow({ title: "Opens another", aside: icon("next", 14) }),
    checkRow({ title: "One of several", sub: "Chosen on its own", checked: true, onChange: () => undefined }),
    pressWith(pressRow({ title: "A model", sub: "With a button of its own", mark: true, look: "bare" }), [button("Delete", { kind: "danger" })]),
    pressRow({ title: "A row with what it does now", sub: "Under the name in a narrow window", mark: true, lead: icon("laptop", 18), aside: "Answers you", wraps: true }),
  ]);
  list.dataset["density"] = density;
  return list;
}

function findModels(): HTMLElement {
  const page = pictured({ width: "820px", padding: "20px 32px", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: "14px" });
  page.dataset["density"] = "roomy";
  const names = Array.from({ length: 12 }, (_, i) => `Model ${i + 1}`);
  const list = shortList({ many: "models", none: "No model fits. Clear a filter or try another word." });
  const draw = (text: string): void => list.show(names.filter((n) => n.toLowerCase().includes(text.toLowerCase())).map((title) => pressRow({ title, sub: "From a service", aside: "Add" })), text !== "");
  const bar = findBar({
    label: "Search models", name: "gallery-find", onSearch: draw, filters: [chip("Free"), chip("Sees images")],
    source: { label: "Where from", name: "gallery-source", options: [{ value: "all", label: "All" }, { value: "here", label: "Local" }, { value: "away", label: "Cloud" }], value: "all", onChange: () => undefined },
  });
  draw("");
  page.append(bar.el, list.el);
  return page;
}

function h(tag: string, className: string, style: Partial<CSSStyleDeclaration> = {}): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  Object.assign(e.style, style);
  return e;
}

function pictured(style: Partial<CSSStyleDeclaration>): HTMLElement {
  const root = dsRoot("window");
  Object.assign(root.style, { borderRadius: "var(--ds-radius-window)", boxShadow: "var(--ds-shadow)", ...style });
  return root;
}

function longTexts(): HTMLElement {
  const box = h("div", "", { display: "flex", flexDirection: "column", gap: "16px" });
  const near = longText({ label: "Near the limit", limit: 100 });
  near.show("Always include prices when you compare things.\nAnswer in two sentences unless I ask for more.");
  const over = longText({ label: "Over the limit", limit: 40 });
  over.show("Always include prices when you compare things.");
  const texts = [longText({ label: "Empty", limit: 100, placeholder: "For example: No jokes." }), near, over];
  for (const { el: text } of texts) text.querySelector("textarea")!.style.height = "80px";
  box.append(...texts.map((t) => t.el));
  return box;
}

function servicePage(): HTMLElement {
  const page = pictured({ width: "820px", overflow: "hidden" });
  page.dataset["density"] = "roomy";
  const title = el("h2", "ds-title");
  showPageTitle(title, "Studio", letterMark("Studio", 34));
  const nothing = (): void => undefined;
  const rows = h("div", "", { padding: "20px 32px" });
  const name = tooltip(el("span", "ds-row-label", ["Free tier"]), { about: "the free tier", points: [{ title: "Free tier", text: "The service may read what you send." }, { title: "With billing on", text: "It does not." }] });
  const explained = el("div", "ds-row", [el("span", "ds-row-text", [name, el("span", "ds-row-sub", ["People may read what you send"])])]);
  rows.append(title, explained, pressRow({ look: "door", title: "Studio", sub: "Thinks", lead: letterMark("Studio", 22) }), pressRow({ look: "door", title: "Local", sub: status("Key refused", "warn"), lead: icon("laptop", 22) }));
  page.append(jobBand("What does what now", [
    jobRow({ label: "Thinks", name: "Claude Haiku 5.5", lead: letterMark("Studio", 34), problem: "The key was refused", fix: "Change key", onClick: nothing }),
    jobRow({ label: "Listens", name: "Dictation", lead: icon("laptop", 34), aside: "Local", onClick: nothing }),
  ]), rows);
  return page;
}

function appPage(): HTMLElement {
  const page = pictured({ width: "820px", padding: "20px 32px", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: "20px" });
  page.dataset["density"] = "roomy";
  const nothing = (): void => undefined;
  const title = el("h2", "ds-title");
  showPageTitle(title, "Studio", appMark({ name: "Studio", size: "page" }), "Notes and pictures of one project");
  const may = (label: string, value: "yes" | "ask"): HTMLElement => {
    const pick = segments(label, [{ value: "yes", label: "Always" }, { value: "ask", label: "Ask" }], nothing);
    pick.show(value);
    return pick.el;
  };
  page.append(
    title,
    lineGroup({ title: "Can read", sub: "Changes nothing", control: may("All", "yes") }, [boxLine("Open a page", may("Open a page", "yes")), boxLine("Find a page", may("Find a page", "ask"))]),
    appGrid([
      appTile({ mark: appMark({ name: "Studio" }), title: "Studio", sub: "Asks before changes", onClick: nothing }),
      appTile({ mark: appMark({ name: "Folder", icon: "file" }), title: "Folder", sub: "Needs your sign-in", end: button("Sign in", { kind: "connect" }), onClick: nothing }),
    ]),
    sayList(["Find my notes about the trip"]),
  );
  return page;
}

export function mountDsGallery(root: HTMLElement, theme: Theme): void {
  applyTheme(theme);
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.body.style.background = dark ? "linear-gradient(160deg, #2b3440, #3d3530)" : "linear-gradient(160deg, #c9d3dc, #e6dfd6)";

  const stage = h("div", "", { display: "flex", gap: "24px", alignItems: "flex-start", padding: "28px" });
  root.appendChild(stage);

  const win = pictured({ width: "820px", height: "600px", display: "flex", overflow: "hidden" });
  const nav = sidebar({ label: "Settings", items: SECTIONS, selected: "general", footer: status("Engine running", "ok") });
  const main = h("div", "", { flex: "1", minWidth: "0", padding: "20px 28px", display: "flex", flexDirection: "column", gap: "20px", overflow: "auto" });
  const title = h("h2", "ds-title");
  title.textContent = "General";
  main.append(
    title,
    group({ title: "Startup" }, [
      row({ label: "Launch at login", sub: "Engine starts quietly with macOS", control: toggle({ checked: true }) }),
      row({ label: "Show in menu bar", control: toggle({ checked: false }) }),
    ]),
    group({ title: "Keyboard shortcuts", foot: "Click a shortcut to record a new one." }, [
      row({ label: "Open palette", lead: "search", control: keycaps(["⌘", "⇧", "Space"]) }),
      row({ label: "Talk (voice only)", lead: "mic", control: keycaps(["⌥", "⇧", "Space"]) }),
    ]),
    group({ title: "Model", action: button("Add model", { kind: "plain", icon: "plus" }) }, [
      row({ label: "Model", sub: "Used for every conversation", control: dropdown({ label: "Model", groups: [{ options: [{ value: "haiku", label: "Claude Haiku 5.5" }, { value: "local", label: "Local (Ollama)" }] }], value: "haiku", onChange: () => undefined }).el }),
      row({ label: "API key", control: textField({ value: "", type: "password", placeholder: "sk-ant-…" }) }),
      row({ label: "Status", control: status("Connected", "ok") }),
    ]),
    h("div", "", { display: "flex", gap: "8px", justifyContent: "flex-end" }),
  );
  main.lastElementChild?.append(button("Delete a model", { kind: "danger", onClick: () => { ask({ title: "Delete Studio Ears?", text: "Engine will not hear you until you download it again. This frees 1.6 GB.", yes: "Delete", onYes: () => undefined }); } }), button("Connect", { kind: "connect" }), button("Test connection"), button("Get a key", { kind: "primary" }));
  win.append(nav.el, main);

  const glass = dsRoot("glass");
  Object.assign(glass.style, { width: "380px", padding: "12px", display: "flex", flexDirection: "column", gap: "10px" });
  glass.append(
    row({ label: "Listening…", sub: "“what's on my calendar this afternoon”", control: keycaps(["esc"], true) }),
    h("div", "", { display: "flex", gap: "8px", flexWrap: "wrap" }),
  );
  glass.lastElementChild?.append(status("Listening", "ok"), status("Slow network", "warn"), status("Mic blocked", "bad"), status("Muted", "off"));
  const passedOver = dimLine("Answer", () => undefined);
  passedOver.set("I told you not to go there alone. They had been waiting for us since morning.");
  glass.append(notification("Polish added", { onLeave: () => undefined }), passedOver.el, el("p", "ds-group-foot", ["Notes stay on this Mac. ", button("About this setting", { kind: "link", inText: true })]));

  const compact = pictured({ width: "380px", padding: "20px", display: "flex", flexDirection: "column", gap: "20px", boxSizing: "border-box" });
  compact.dataset["window"] = "windows";
  compact.append(barChart({
    label: "Six colours",
    series: [{ name: "One", tone: "1" }, { name: "Two", tone: "2" }, { name: "Three", tone: "3" }, { name: "Four", tone: "4" }, { name: "Five", tone: "5" }, { name: "Other", tone: "other" }],
    columns: Array.from({ length: 7 }, (_, i) => ({ title: `Day ${i + 1}`, tick: String(i + 1), values: [6, 5, 4, 3, 2, 1].map((n) => n * (1 + (i % 3))), total: String(21 * (1 + (i % 3))) })),
    leastStep: 1, format: String, formatTick: String,
  }), dropdowns(), listIn("List in a panel", "compact"), listIn("List in Settings", "roomy"), disclosure({ label: "What else is sent, and data terms", isOpen: true }, ["Your messages go to the service you chose. It keeps them for 30 days."]));

  const longTextWindow = pictured({ width: "820px", padding: "20px 32px", boxSizing: "border-box" });
  longTextWindow.dataset["density"] = "roomy";
  longTextWindow.append(longTexts());

  const windows = h("div", "", { display: "flex", flexDirection: "column", gap: "24px" });
  windows.append(win, servicePage(), appPage(), findModels(), longTextWindow);
  stage.append(windows, h("div", "", { display: "flex", flexDirection: "column", gap: "24px" }));
  stage.lastElementChild?.append(compact, glass);
}
