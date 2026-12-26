import { describe, expect, test } from "bun:test";
import { DESIGN_DOOR } from "./design-kinds.js";
import { collectDesign, designCounts, designFindings, designParts, isDesignScanned, r18Design } from "./design-rules.js";
import { readRepoText } from "./repo-graph.js";

const UI = "apps/overlay/src/ui";
const CSS = "apps/overlay/src/tasks/new.css";
const TS = "apps/overlay/src/tasks/new.ts";
const HTML = "apps/overlay/task.html";
const kinds = (path: string, text: string): string[] => designFindings(path, text).map((f) => `${f.line} ${f.kind}`);
type Case = [name: string, text: string, expected: string[]];
const times = (count: number, finding: string): string[] => Array.from({ length: count }, () => finding);

function reports(path: string, cases: readonly Case[]): void {
  for (const [name, text, expected] of cases) test(`reports ${name}`, () => expect(kinds(path, text)).toStrictEqual(expected));
}

function frees(path: string, cases: readonly [name: string, text: string][]): void {
  for (const [name, text] of cases) test(`${name} is free`, () => expect(kinds(path, text)).toStrictEqual([]));
}

describe("css outside the design system", () => {
  reports(CSS, [
    ["raw colours, each one counted on its line", ".a { color: #fff; background: linear-gradient(rgba(0, 0, 0, 0.1),\n oklch(0.9 0 0)); }\n.b { border: 1px solid white; }", ["1 colour", "1 colour", "2 colour", "3 colour"]],
    ["lab, lch, oklab, hwb and color()", ".a { color: lab(50% 1 1); fill: lch(50% 1 1); stroke: oklab(.5 0 0); outline-color: hwb(1 0% 0%); background: color(display-p3 1 0 0); }", times(5, "1 colour")],
    ["functions that start with none or a sign", ".a { color: hsl(none 0% 0%); fill: oklch(none 0 0); stroke: hsl(-30 50% 50%); }", times(3, "1 colour")],
    ["any named colour, in any case", ".a { color: tomato; background: RebeccaPurple; border: 1px solid RED; }", times(3, "1 colour")],
    ["a raw colour in a custom property and in a fallback", ".a { --mine: #123456; color: var(--ds-text, #000); fill: var(--ds-a, var(--ds-b, red)); }", times(3, "1 colour")],
    ["text size in every unit", ".a { font-size: 13px; }\n.a { font-size: 1.2em; }\n.a { font-size: 9pt; }\n.a { font-size: 2vw; }\n.a { font-size: 13PX; }", ["1 text size", "2 text size", "3 text size", "4 text size", "5 text size"]],
    ["text size in percent and keywords", ".a { font-size: 120%; }\n.a { font-size: larger; }\n.a { font: 500 small/1.2 var(--ds-font); }", ["1 text size", "2 text size", "3 text size"]],
    ["the font shorthand and a font of its own", ".a { font: 500 1rem/1.2 var(--ds-font); }\n.b { font-family: Georgia, serif; }", ["1 text size", "2 text size"]],
    ["a raw size in a fallback, nested too", ".a { font-size: var(--ds-text-body, 13px); border-radius: var(--ds-a, var(--ds-b, 4px)); }", ["1 text size", "1 radius"]],
    ["radius", ".a { border-radius: 9px; border-top-left-radius: 4px; -webkit-border-radius: 3px; }", times(3, "1 radius")],
    ["every kind of shadow", ".a { box-shadow: 0 1px 2px var(--ds-line); }\n.a { text-shadow: 0 1px 0 var(--ds-line); }\n.a { filter: drop-shadow(0 1px 2px var(--ds-line)); }", ["1 shadow", "2 shadow", "3 shadow"]],
    ["a shadow next to a ring, and a line on one side", ".a { box-shadow: 0 0 0 1px var(--ds-line), 0 2px 4px var(--ds-line); }\n.a { box-shadow: inset 0 -1px 0 var(--ds-line); }", ["1 shadow", "2 shadow"]],
    ["motion, in the shorthand and in *-duration", ".a { transition: opacity 120ms; animation: spin .8s linear; }\n.b { transition-duration: 1.0s; animation-duration: 200MS; }", ["1 motion", "1 motion", "2 motion", "2 motion"]],
    ["a size hidden in a custom property, also behind an alias", ".a { --my-size: 13px; font-size: var(--my-size); }\n.b { --one: 120ms;\n --two: var(--one); transition: opacity var(--two); }", ["1 hidden size", "2 hidden size"]],
    ["a look that takes its size from a property this file does not set", ".a { font-size: var(--my-size); }", ["1 hidden size"]],
    ["a text size next to a line height", ".a { font: 400 13px/18px var(--ds-font); }", ["1 text size"]],
    ["a token that is set again", ".a { --ds-text-body: 15px; }\n.a { --dd-pad: 1px; }", ["1 token", "2 token"]],
    ["a bare control, in a list, with a state and in capitals", "main button:hover { gap: 1px; }\n.a, .b > input[type=\"text\"] { gap: 1px; }\nBUTTON { gap: 1px; }", ["1 control", "2 control", "3 control"]],
    ["option, datalist and dialog", "option { gap: 1px; }\ndatalist { gap: 1px; }\ndialog { gap: 1px; }", ["1 control", "2 control", "3 control"]],
    ["a control inside :is() and :where()", ":is(button) { gap: 1px; }\n.a :where(.b, select):hover { gap: 1px; }", ["1 control", "2 control"]],
    ["a part of a shared component", ".mine .ds-btn { gap: 1px; }\n.x:has(.dd-trigger) { gap: 1px; }\n[class*=\"ds-\"] { gap: 1px; }\n[class^='dd-'] { gap: 1px; }", ["1 part of ui", "2 part of ui", "3 part of ui", "4 part of ui"]],
    ["inside a media query and after a nested rule, on the right line", "@media (min-width: 1px) {\n  .a {\n    color: #000;\n    .b { gap: 1px; }\n    color: #111;\n  }\n}", ["3 colour", "5 colour"]],
  ]);
  frees(CSS, [
    ["layout, comments, addresses and names with a colour word", `/* #fff, 13px */\n.white-list, .red { display: grid; gap: 7px; width: 320px; border: 1px solid var(--ds-line); grid-area: red; animation-name: tomato; }\n.b { background: url("data:image/svg+xml,#abc") transparent; content: "red"; transition: color var(--ds-fast); }`],
    ["a look from tokens", ".a { color: var(--ds-text); font: 500 var(--ds-text-body)/1.3 var(--ds-font); font-family: inherit; border-radius: var(--ds-radius-ctl); box-shadow: var(--ds-edge); transition: opacity var(--ds-fast) var(--ds-ease); }"],
    ["a line height next to a text token", ".a { font: 400 var(--ds-text-body)/18px var(--ds-font); }\n.b { font: 400 var(--ds-text-body)/calc(var(--ds-gap) + 18px) var(--ds-font); }"],
    ["a token through a custom property", ".a { --mine: var(--ds-text-small); font-size: var(--mine); }"],
    ["a round shape, no radius, no animation, a mask and currentColor", ".a { border-radius: 50%; }\n.b { border-radius: 0; animation: none; -webkit-mask-image: linear-gradient(black, transparent); color: currentColor; }"],
    ["a pure ring", ".a { box-shadow: 0 0 0 2px var(--ds-accent); }\n.b { box-shadow: inset 0 0 0 0.5px var(--ds-ctl-line), var(--ds-ctl-drop); }"],
    ["a custom property used for geometry", ".a { --w: 320px; width: var(--w); }\n.b { --p-size: 88px; }\n.c { --pad: 4px; padding: var(--pad); border-radius: calc(var(--ds-radius-group) - var(--pad)); }"],
    ["a class called button, and a control as an ancestor or inside :not()", ".button { gap: 1px; }\nbutton .a { gap: 1px; }\n.b:not(select) { gap: 1px; }"],
  ]);
});

describe("css inside the design system", () => {
  const LOOK = ".x-row { color: #fff; font-size: 13px; border-radius: 4px; box-shadow: 0 1px 2px var(--ds-line); transition: opacity 120ms; }";
  const ALL = ["1 colour", "1 text size", "1 radius", "1 shadow", "1 motion"];

  test("a component takes tokens too, but may style controls, ds parts and tokens", () => {
    expect(kinds(`${UI}/menu/menu.css`, LOOK)).toStrictEqual(ALL);
    expect(kinds(`${UI}/menu/menu.css`, ".menu .ds-icon { gap: 1px; } button { gap: 1px; } .menu { --ds-mine: var(--ds-text); }")).toStrictEqual([]);
  });

  test("css anywhere else in ui/ fails, in a file or in code", () => {
    for (const path of [`${UI}/menu.css`, `${UI}/menu/other.css`, `${UI}/menu/menu.scss`, `${UI}/a/b/b.css`]) expect(kinds(path, ".a { gap: 1px; }")).toStrictEqual(["1 stray css"]);
    expect(kinds(`${UI}/menu/menu.ts`, "\nconst css = `.a { gap: 1px; }`;")).toStrictEqual(["2 stray css"]);
  });

  test("the theme sets tokens with raw values, and nothing but tokens", () => {
    expect(kinds(`${UI}/theme/colours.css`, ":root { color-scheme: light dark; --ds-text: #111; --ds-text-body: 13px; --ds-fast: 120ms; }")).toStrictEqual([]);
    expect(kinds(`${UI}/theme/colours.css`, ".a { --ds-text: #111; }\n.a { color: #111; gap: 1px; }\n.a { --mine: 13px; }")).toStrictEqual(["2 stray css", "2 stray css", "3 stray css"]);
    expect(kinds(`${UI}/theme/colours.ts`, 'export const ink = "#111";\nconst css = `.a { gap: 1px; }`;\nel("div").style.color = ink;')).toStrictEqual(["2 stray css", "3 inline look"]);
    expect(kinds(`${UI}/themes/colours.ts`, 'export const ink = "#111";')).toStrictEqual(["1 colour"]);
  });

  test("component code builds controls and ds classes, but takes no raw colour", () => {
    expect(kinds(`${UI}/menu/menu.ts`, 'el("button", "ds-btn");\nel("div").style.color = "#fff";')).toStrictEqual(["2 inline look", "2 colour"]);
  });
});

describe("code outside the design system", () => {
  reports(TS, [
    ["hand-made controls", 'document.createElement("button");\nh("select", "x");\nel(`input`);\nmake("textarea", {});\ncreateNode("dialog");', ["1 element", "2 element", "3 element", "4 element", "5 element"]],
    ["option and datalist", 'h("option");\nh("datalist");', ["1 element", "2 element"]],
    ["a control tag in a later argument, a ternary and a const", 'make(parent, "button");\nel(open ? "div" : "button");\nconst tag = "select" as const;\nel(tag);', ["1 element", "2 element", "4 element"]],
    ["a control from a builder of this file, whatever its name", 'function node(tag: string) { return document.createElement(tag); }\nnode("button");\nconst part = (t: string) => document.createElement(t);\npart("input");', ["2 element", "4 element"]],
    ["the old choice", 'import { choice, h } from "../settings/dom.js";', ["1 element"]],
    ["the old select and textInput", 'import { h, select } from "../settings/dom.js";\nimport {\n  textInput as field,\n} from "../settings/dom.js";\nexport { select } from "../settings/dom.js";\nimport * as dom from "../settings/dom.js";\nimport { popup } from "../ui/ds.js";', ["1 element", "3 element", "5 element", "6 element", "7 element"]],
    ["a look set on a node", 'node.style.color = tone;\nnode.style["color"] = tone;\nnode.style.background += tone;\nnode.style.transition = t;\nnode.style.filter = f;\nnode.style.cssText = c;\nnode.style.outline = o;\nnode.style.fill = o;\nnode.style.stroke = o;', [1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => `${line} inline look`)],
    ["a look set through a call", 'node.style.setProperty("font-size", size);\nnode.setAttribute("style", text);\nObject.assign(node.style, { borderRadius: r, left: x });\nnode.setAttribute("fill", "red");', ["1 inline look", "2 inline look", "3 inline look", "4 inline look"]],
    ["a style given as an option", 'h("div", { attrs: { style: "gap: 1px" } });\nh("div", { style: `left: ${x}px` });', ["1 inline look", "2 inline look"]],
    ["a role of a control, in a call, a property, attrs and html", 'node.setAttribute("role", "button");\nset(node, { role: open ? null : "combobox" });\nh("div", { attrs: { role: "option" } });\nnode.role = "slider";\nconst page = `<div role="tab"></div>`;\nconst kind = "switch";\nnode.setAttribute("role", kind);', ["1 element", "2 element", "3 element", "4 element", "5 element", "7 element"]],
    ["every role of a control", ["button", "switch", "checkbox", "radio", "slider", "combobox", "listbox", "option", "menuitem", "menuitemradio", "tab", "textbox"].map((role) => `f({ role: "${role}" });`).join(" "), times(12, "1 element")],
    ["a control with a role once", 'h("button", { attrs: { role: "radio" } }, [h("div", { attrs: { role: "option" } })]);\nconst page = `<button role="tab">`;', ["1 element", "1 element", "2 element"]],
    ["an editable node", 'node.contentEditable = "true";\nnode.setAttribute("contenteditable", "");\nf({ contentEditable: "plaintext-only" });\nconst page = "<div contenteditable></div>";', ["1 element", "2 element", "3 element", "4 element"]],
    ["a look behind a const", 'const s = node.style;\ns.color = tone;\nconst look = {\n  fontSize: "15px",\n} as const;\nObject.assign(node.style, look);\nObject.assign(s, { borderRadius: r });', ["2 inline look", "4 inline look", "7 inline look"]],
    ["a raw value in a custom property", 'node.style.setProperty("--my-tone", "tomato");\nnode.style.setProperty("--my-tone", "#fff");\nnode.style.setProperty("--my-size", "15px");\nconst slow = "200ms";\nnode.style.setProperty("--my-time", slow);', ["1 colour", "2 colour", "3 hidden size", "5 hidden size"]],
    ["a token set from code", 'node.style.setProperty("--ds-accent", tone);\nconst vars = { "--ds-win": tone };', ["1 token", "2 token"]],
    ["classes of the design system given by hand", 'node.className = "mine ds-btn";\nnode.classList.add("dd-panel");\nel("div", `ds-btn-${kind}`);', ["1 part of ui", "2 part of ui", "3 part of ui"]],
    ["colours in strings, in every part of a template", 'const hex = "#ff0000";\nconst all = `#fff ${a}\n #000 ${b}\n rgba(${c}, 1)`;', ["1 colour", "2 colour", "3 colour", "4 colour"]],
    ["a hex in a css-like value", 'f("linear-gradient(#fff, #000)");\nf(" #fff ");\nf("1px solid #123");\nf("color: #123");\nf("#fff, #000");', ["1 colour", "1 colour", "2 colour", "3 colour", "4 colour", "5 colour", "5 colour"]],
    ["css in a string, each finding on its line", "const css = `\n.a { color: red;\n  font-size: ${size}px; }\nbutton { gap: 1px; }\n`;", ["4 control", "2 colour", "3 text size"]],
    ["css and controls of a page in a string", "const page = `<style>\n.a { color: #fff; }\n</style>\n<button>`;", ["2 colour", "4 element"]],
  ]);
  frees(TS, [
    ["looking for a control or an id", 'root.querySelector("button"); target.closest("input"); names.includes("select"); root.querySelector("#fade"); node.classList.contains("ds-btn");'],
    ["a control word in a call that builds nothing", 'known("input"); on("input", f); emit("select"); track("button"); document.createTextNode("button"); new Event("input");'],
    ["a class or a text called like a control", 'el("div", "button"); h("span", "select", "input");'],
    ["geometry and live data", 'node.style.left = x; node.style.setProperty("--pl-at", y); node.style["height"] = h; node.style.animationDelay = d; node.style.colorScheme = "dark"; pill.dataset["style"] = s; look.style = s;'],
    ["plain words, and an svg without a colour of its own", 'say("red, see #12 and issue #1234567"); button("Save"); svg.setAttribute("fill", "none"); path.setAttribute("stroke", "currentColor"); f({ style: "currency" });'],
    ["reading a role, a role of no control, and a node that is not editable", 'root.querySelector("[role=button], [contenteditable]"); if (node.role === "button" || node.getAttribute("role") === "tab") f({ role: "status" }); node.setAttribute("role", "group"); node.contentEditable = "false"; const page = `<p role="note" contenteditable="false">`;'],
    ["clearing a look", 'node.style.color = ""; node.style.boxShadow = "none"; node.style.setProperty("font-size", ""); node.style.setProperty("color", null); Object.assign(node.style, { background: "none", color: "" });'],
    ["a parameter with the name of a style const", 'const s = node.style; function paint(s: Tone) { s.color = tone; }'],
    ["live data in a custom property", 'node.style.setProperty("--w", `${width}px`); node.style.setProperty("--at", "0"); node.style.setProperty("--mine", "var(--ds-text)");'],
    ["text that looks like a hex", 'say("issue #123"); say("Fix: #123, then #abc"); say(`${n} #123`); go(`#${item.id}`); link.href = "#fab"; location.hash = open ? "#fab" : ""; if (location.hash === "#add") f({ href: "#bad" }); link.setAttribute("href", "#fee"); location.hash.startsWith("#ace"); const page = `<a href="#fab">x</a>`;'],
    ["other helpers of the settings", 'import { h, row } from "../settings/dom.js"; import { select } from "./list.js";'],
  ]);

  test("the theme and the orb keep their colour data, but no hand-made controls; only the theme sets tokens", () => {
    const text = 'const text = "#1c1b1a";\nel("button");\nroot.style.setProperty("--ds-win", tone);';
    expect(kinds("apps/overlay/src/appearance/color.ts", text)).toStrictEqual(["2 element"]);
    expect(kinds("apps/overlay/src/presence/looks.ts", text)).toStrictEqual(["2 element", "3 token"]);
  });

  test("a control in jsx counts", () => {
    expect(kinds("apps/overlay/src/tasks/new.tsx", 'const a = <button style={{ gap: 1 }} />;\nconst b = <div role="button" contentEditable />;')).toStrictEqual(["1 element", "1 inline look", "2 element", "2 element"]);
  });
});

describe("a page", () => {
  reports(HTML, [
    ["its own styles", "<style>\n.a { color: #fff; }\n</style>", ["2 colour"]],
    ["style in any quotes or none", "<div style=\"gap: 1px\"></div>\n<div style='font: \"x\"'></div>\n<div style=gap:1px></div>", ["1 inline look", "2 inline look", "3 inline look"]],
    ["controls, in capitals too", '<button></button>\n<SELECT></SELECT>\n<input type="text">\n<textarea></textarea>', ["1 element", "2 element", "3 element", "4 element"]],
    ["roles of controls and editable text", '<div role="button"></div>\n<div role=slider></div>\n<p contenteditable></p>\n<p contenteditable="true"></p>', ["1 element", "2 element", "3 element", "4 element"]],
    ["colour attributes and classes of the design system", '<svg fill="#fff" stroke="red"></svg>\n<div class="a ds-btn"></div>', ["1 colour", "1 colour", "2 part of ui"]],
    ["its own scripts", '<script>\ndocument.createElement("button");\n</script>', ["2 element"]],
  ]);
  frees(HTML, [["a clean page", '<!-- <button> -->\n<svg fill="none" stroke="currentColor"></svg><div class="page" id="x"></div>\n<script type="module" src="/src/x.ts"></script>']]);
});

test("the design system has one door, its components keep their files, and it knows no feature", () => {
  const edges: [string, string][] = [
    [TS, `${UI}/index.ts`],
    [TS, `${UI}/ds.ts`],
    [`${UI}/ds-gallery.ts`, `${UI}/dropdown/dropdown.ts`],
    [`${UI}/dropdown/dropdown.ts`, `${UI}/dropdown/surface.ts`],
    [`${UI}/menu/menu.ts`, `${UI}/dropdown/dropdown.ts`],
    [`${UI}/menu/menu.ts`, `${UI}/ds.ts`],
    ["apps/overlay/src/gallery.ts", `${UI}/ds-gallery.ts`],
    ["apps/daemon/src/index.ts", "packages/kernel/src/index.ts"],
    [TS, `${UI}/dropdown/surface.ts`],
    [`${UI}/menu/menu.ts`, `${UI}/dropdown/surface.ts`],
    [`${UI}/dropdown/dropdown.ts`, TS],
  ];
  const texts = [[TS, 'import a from "x";\nimport { place } from "../ui/dropdown/surface.js";']] as const;
  expect(collectDesign(texts, edges.map(([from, to]) => ({ from, to }))).map((f) => `${f.kind}: ${f.path}:${f.line} ${f.what}`)).toStrictEqual([
    `door: ${TS}:2 imports ${UI}/dropdown/surface.ts`,
    `door: ${UI}/menu/menu.ts:1 imports ${UI}/dropdown/surface.ts`,
    `upward: ${UI}/dropdown/dropdown.ts:1 imports ${TS}`,
  ]);
});

test("everything in the overlay is scanned, except the shared sheets, tests and the build", () => {
  const scanned = [CSS, TS, HTML, "packages/contracts/src/approval-card.ts", "apps/overlay/extra/a.css", "apps/overlay/src/a.scss", "apps/overlay/src/page.html", ...["tsx", "js", "jsx", "mts"].map((ext) => `apps/overlay/src/a.${ext}`), `${UI}/new.css`, `${UI}/dropdown/dropdown.css`, `${UI}/ds.ts`];
  const free = [...["tokens", "ds", "windows", "presence"].map((name) => `${UI}/${name}.css`), "apps/overlay/src/tasks/new.test.ts", "apps/overlay/src/x.test-util.ts", "apps/overlay/src/x.fixture.ts", "apps/overlay/vite.config.ts", "apps/overlay/src-tauri/a.html", "apps/overlay/dist/a.css", "apps/overlay/README.md", "packages/kernel/src/index.ts"];
  expect([...scanned, ...free].filter(isDesignScanned)).toStrictEqual(scanned);
});

describe("the baseline", () => {
  const findings = designFindings(CSS, ".a { color: #fff; }\n.b { color: #000; }");
  const key = `${CSS} colour`;

  test("equal to the code passes", () => {
    expect(designCounts(findings)).toStrictEqual({ [key]: 2 });
    expect(r18Design(findings, { [key]: 2 })).toStrictEqual([]);
  });

  test("a new finding fails and names every place, the door, what is there and the way out", () => {
    const parts = designParts(readRepoText(DESIGN_DOOR));
    expect(parts).toContain("dropdown");
    expect(parts).not.toContain("DropdownOptions");
    const message = r18Design(findings, { [key]: 1 }, parts)[0]?.message;
    for (const words of ["has 2", `${CSS}:1 color: #fff`, `${CSS}:2 color: #000`, "var(--ds-", DESIGN_DOOR, "textField, toggle", "Do not raise baseline.json"]) expect(message).toContain(words);
    expect(message).toEndWith("New ones are in your git diff.");
    expect(r18Design(findings, {})).toHaveLength(1);
  });

  test("a control or a part that was restyled is told how to be placed", () => {
    const messages = r18Design(designFindings(CSS, "button { gap: 1px; }\n.ds-btn { gap: 1px; }"), {}).map((v) => v.message);
    expect(messages).toHaveLength(2);
    for (const message of messages) expect(message).toContain("to place it, put your own class on it or on its wrapper");
  });

  test("a place that was cleaned must leave the baseline", () => {
    expect(r18Design(findings, { [key]: 3 })[0]?.message).toContain("lower it to 2");
    expect(r18Design([], { [key]: 2 })[0]?.message).toContain("delete the entry");
  });
});
