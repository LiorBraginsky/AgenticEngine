import { describe, expect, test } from "bun:test";
import { collectDesign, designCounts, designFindings, isDesignScanned, r18Design } from "./design-rules.js";

const CSS = "apps/overlay/src/tasks/new.css";
const TS = "apps/overlay/src/tasks/new.ts";
const kinds = (path: string, text: string): string[] => designFindings(path, text).map((f) => `${f.line} ${f.kind}`);

describe("css outside the design system", () => {
  const cases: [string, string, string[]][] = [
    ["raw colours in every notation, each one counted", ".a { color: #fff; background: linear-gradient(rgba(0, 0, 0, 0.1), oklch(0.9 0 0)); }\n.b { border: 1px solid white; }", ["1 colour", "1 colour", "1 colour", "2 colour"]],
    ["a raw colour behind a new custom property", ".a { --mine: #123456; }", ["1 colour"]],
    ["text size, also in the shorthand, and a font of its own", ".a { font-size: 13px; }\n.b { font: 500 1rem/1.2 var(--ds-font); }\n.c { font-family: Georgia, serif; }", ["1 text size", "2 text size", "3 text size"]],
    ["radius, shadow and motion", ".a { border-radius: 9px; border-top-left-radius: 4px; }\n.b { box-shadow: 0 1px 2px var(--ds-line); }\n.c { transition: opacity 120ms; animation: spin .8s linear; }", ["1 radius", "1 radius", "2 shadow", "3 motion", "3 motion"]],
    ["a bare control, also inside a list and with a state", "main button:hover { gap: 1px; }\n.a, .b > input[type=\"text\"] { gap: 1px; }", ["1 control", "2 control"]],
    ["a part of a shared component", ".mine .ds-btn { gap: 1px; }\n.x:has(.dd-trigger) { gap: 1px; }", ["1 part of ui", "2 part of ui"]],
    ["inside a media query, on the right line", "@media (min-width: 1px) {\n  .a {\n    color: #000;\n  }\n}", ["3 colour"]],
  ];
  for (const [name, css, expected] of cases) test(`reports ${name}`, () => expect(kinds(CSS, css)).toStrictEqual(expected));

  test("layout, tokens, comments, addresses and names that contain a colour word are free", () => {
    expect(kinds(CSS, `/* #fff, 13px */
.white-list, .red { display: grid; gap: 7px; width: 320px; border: 1px solid var(--ds-line); }
.a { color: var(--ds-text); font: 500 var(--ds-text-body)/1.3 var(--ds-font); font-family: inherit; border-radius: calc(var(--ds-radius-ctl) - 0); box-shadow: var(--ds-edge); }
.b { transition: opacity var(--ds-fast) var(--ds-ease); border-radius: 50%; animation: none; background: url("data:image/svg+xml,#abc") transparent; }
.c { -webkit-mask-image: linear-gradient(black, transparent); color: currentColor; }
.button { gap: 1px; }`)).toStrictEqual([]);
  });
});

describe("code outside the design system", () => {
  test("reports hand-made controls, whatever the helper is called", () => {
    expect(kinds(TS, 'document.createElement("button");\nh("select", "x");\nel(`input`);\nmake("textarea", {});')).toStrictEqual(["1 element", "2 element", "3 element", "4 element"]);
  });

  test("reports a look set from code and colours in strings", () => {
    expect(kinds(TS, `node.style.color = tone;
node.style.setProperty("font-size", size);
node.setAttribute("style", text);
Object.assign(node.style, { borderRadius: r, left: x });
const css = \`a { color: rgba(1, 2, 3, \${alpha}); }\`;
const hex = "#ff0000";`)).toStrictEqual(["1 inline look", "2 inline look", "3 inline look", "4 inline look", "5 colour", "6 colour"]);
  });

  test("looking for a control, geometry and plain words are free", () => {
    expect(kinds(TS, `root.querySelector("button"); target.closest("input"); names.includes("select");
node.style.left = x; node.style.setProperty("--pl-at", y); say("red, see #12 and issue #1234567");
el("div"); button("Save");`)).toStrictEqual([]);
  });

  test("the window colours and the orb keep their own colour data, but no hand-made controls", () => {
    expect(kinds("apps/overlay/src/appearance/color.ts", 'const text = "#1c1b1a";\nel("button");')).toStrictEqual(["2 element"]);
  });
});

test("a page carries no look of its own", () => {
  expect(kinds("apps/overlay/task.html", '<style>\n.a { color: #fff; }\n</style>\n<div style="gap: 1px"></div>\n<button></button>')).toStrictEqual(["2 colour", "4 inline look", "5 element"]);
});

test("the design system has one door, and it knows no feature", () => {
  const ui = "apps/overlay/src/ui";
  const edges: [string, string][] = [
    [TS, `${ui}/index.ts`],
    [TS, `${ui}/ds.ts`],
    [`${ui}/ds-gallery.ts`, `${ui}/dropdown/dropdown.ts`],
    ["apps/overlay/src/gallery.ts", `${ui}/ds-gallery.ts`],
    ["apps/daemon/src/index.ts", "packages/kernel/src/index.ts"],
    [TS, `${ui}/dropdown/surface.ts`],
    [`${ui}/dropdown/dropdown.ts`, TS],
  ];
  expect(collectDesign([], edges.map(([from, to]) => ({ from, to }))).map((f) => `${f.kind}: ${f.path} ${f.what}`)).toStrictEqual([
    `door: ${TS} imports ${ui}/dropdown/surface.ts`,
    `upward: ${ui}/dropdown/dropdown.ts imports ${TS}`,
  ]);
});

test("the design system, tests and other packages are not scanned; the approval card is", () => {
  const paths = [CSS, TS, "apps/overlay/task.html", "packages/contracts/src/approval-card.ts", "apps/overlay/src/ui/ds.css", "apps/overlay/src/tasks/new.test.ts", "apps/overlay/src/x.test-util.ts", "apps/overlay/vite.config.ts", "packages/kernel/src/index.ts"];
  expect(paths.filter(isDesignScanned)).toStrictEqual(paths.slice(0, 4));
});

describe("the baseline", () => {
  const findings = designFindings(CSS, ".a { color: #fff; }\n.b { color: #000; }");
  const key = `${CSS} colour`;

  test("equal to the code passes", () => {
    expect(designCounts(findings)).toStrictEqual({ [key]: 2 });
    expect(r18Design(findings, { [key]: 2 })).toStrictEqual([]);
  });

  test("a new finding fails and names every place and the way out", () => {
    const [problem] = r18Design(findings, { [key]: 1 });
    expect(problem?.message).toContain("has 2");
    expect(problem?.message).toContain("line 1: color: #fff");
    expect(problem?.message).toContain("line 2: color: #000");
    expect(problem?.message).toContain("var(--ds-");
    expect(r18Design(findings, {})).toHaveLength(1);
  });

  test("a place that was cleaned must leave the baseline", () => {
    expect(r18Design(findings, { [key]: 3 })[0]?.message).toContain("lower it to 2");
    expect(r18Design([], { [key]: 2 })[0]?.message).toContain("delete the entry");
  });
});
