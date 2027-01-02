type Shape = readonly [tag: "path" | "circle" | "rect", attrs: Readonly<Record<string, string>>];
const p = (d: string): Shape => ["path", { d }];
const ICONS = {
  gear: [["circle", { cx: "12", cy: "12", r: "3" }], p("M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1")],
  brain: [p("M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1")],
  mic: [["rect", { x: "9", y: "3", width: "6", height: "11", rx: "3" }], p("M5 11a7 7 0 0 0 14 0M12 18v3")],
  micOff: [p("M15 10V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3M4 3l16 18")],
  wave: [p("M3 12h1.5M7 9v6M10.5 5v14M14 8v8M17.5 10v4M19.5 12h1.5")],
  eye: [p("M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"), ["circle", { cx: "12", cy: "12", r: "3" }]],
  plug: [p("M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4")],
  lock: [["rect", { x: "5", y: "11", width: "14", height: "10", rx: "2" }], p("M8 11V7a4 4 0 0 1 8 0v4")],
  chart: [p("M4 20h16M7 20v-7M12 20V5M17 20v-10")],
  gauge: [p("M4.2 17.5a9 9 0 1 1 15.6 0M12 14.5l4-5")],
  sliders: [p("M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"), ["circle", { cx: "16", cy: "6", r: "2" }], ["circle", { cx: "10", cy: "12", r: "2" }], ["circle", { cx: "18", cy: "18", r: "2" }]],
  info: [["circle", { cx: "12", cy: "12", r: "9" }], p("M12 11v6M12 7.5v.5")],
  keyboard: [["rect", { x: "2", y: "6", width: "20", height: "12", rx: "2" }], p("M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10")],
  typeTalk: [p("M4 7h10M4 12h7"), ["rect", { x: "15", y: "9", width: "5", height: "9", rx: "2.5" }]],
  plus: [p("M12 5v14M5 12h14")],
  check: [p("M5 12l5 5 9-10")],
  x: [p("M6 6l12 12M18 6L6 18")],
  search: [["circle", { cx: "11", cy: "11", r: "7" }], p("M20 20l-4-4")],
  chat: [p("M4 5h16v11H9l-5 4z")],
  copy: [["rect", { x: "8", y: "8", width: "12", height: "12", rx: "2" }], p("M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3")],
  back: [p("M15 6l-6 6 6 6")],
  palette: [p("M12 3a9 9 0 1 0 0 18c1.6 0 2-1 1.6-2.2-.5-1.5.4-2.8 2-2.8H18a3 3 0 0 0 3-3.2C20.7 7 16.9 3 12 3z"), p("M7.5 12h.01M10 7.8h.01M15 7.8h.01")],
  checklist: [p("M4 6.5l1.5 1.5L8.5 5M4 13.5L5.5 15l3-3M12 7h8M12 14h8M12 19.5h5")],
  next: [p("M9 6l6 6-6 6")],
  book: [p("M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"), p("M5 17a3 3 0 0 1 3-3h11")],
  down: [p("M6 9l6 6 6-6")],
  send: [p("M5 12h14M13 6l6 6-6 6")],
  file: [p("M6 3h8l4 4v14H6zM14 3v4h4")],
  link: [p("M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1")],
  code: [p("M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14")],
  laptop: [["rect", { x: "5", y: "5", width: "14", height: "10", rx: "1.5" }], p("M2.5 18.5h19")],
} as const satisfies Record<string, readonly Shape[]>;
export type IconName = keyof typeof ICONS;

const SVG_NS = "http://www.w3.org/2000/svg";
export function icon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ds-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of ICONS[name]) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.appendChild(shape);
  }
  return svg;
}
