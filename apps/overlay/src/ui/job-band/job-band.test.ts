import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { icon, jobBand, jobRow } from "../index.js";

test("a job is one button that says what it is, what does it and where", () => {
  let presses = 0;
  const row = jobRow({ label: "Thinks", name: "Model A", lead: icon("brain", 34), aside: "On this Mac", onClick: () => presses++, attrs: { name: "job thinks" } });
  row.click();
  expect([row.tagName, row.getAttribute("type"), row.getAttribute("name"), presses]).toEqual(["BUTTON", "button", "job thinks", 1]);
  expect([...row.querySelectorAll(".ds-job-label, .ds-job-name")].map((n) => n.textContent)).toEqual(["Thinks", "Model A", "On this Mac"]);
  expect(row.querySelector(".ds-status")).toBeNull();
});

test("a job with a problem says it in warning colour, and with a way out only that button can be pressed", () => {
  let presses = 0;
  const about = { label: "Thinks", name: "Model A", lead: icon("brain", 34), problem: "The key was refused", onClick: () => presses++, attrs: { name: "job thinks" } };
  const open = jobRow(about);
  const said = open.querySelector<HTMLElement>(".ds-status");
  expect([open.tagName, said?.textContent, said?.dataset["kind"]]).toEqual(["BUTTON", "The key was refused", "warn"]);
  const stuck = jobRow({ ...about, fix: "Change key" });
  stuck.click();
  expect([stuck.tagName, presses]).toEqual(["DIV", 0]);
  const fix = stuck.querySelector("button");
  fix?.click();
  expect([fix?.textContent, fix?.getAttribute("name"), presses]).toEqual(["Change key", "job thinks", 1]);
});

test("the band names itself, tells a screen reader what changed, and takes its look from tokens", () => {
  const band = jobBand("What does what now", [jobRow({ label: "Speaks", name: "<b>x</b>", lead: icon("wave"), onClick: () => undefined })]);
  expect([band.getAttribute("role"), band.getAttribute("aria-label"), band.getAttribute("aria-live"), band.children.length]).toEqual(["group", "What does what now", "polite", 1]);
  expect(band.querySelector("b")).toBeNull();
  expect(readFileSync(join(import.meta.dir, "job-band.css"), "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});
