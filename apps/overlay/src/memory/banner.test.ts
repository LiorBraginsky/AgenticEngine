/** The Memory window's banner speaks only when something is wrong. */
import { expect, test } from "bun:test";
import { renderBanner, type BannerEl } from "./banner.js";

test("connected hides the banner; a down state shows it with an honest message", () => {
  const el: BannerEl = { dataset: {}, hidden: false, textContent: "Checking connection…" };
  renderBanner(el, "unreachable");
  expect(el.hidden).toBe(false);
  expect(el.textContent).toBe("Daemon unreachable — is the engine running?");
  renderBanner(el, "connected");
  expect(el.hidden).toBe(true);
  expect(el.dataset.state).toBe("connected");
  renderBanner(el, "unauthorized");
  expect(el.hidden).toBe(false);
  expect(el.textContent).toContain("Token rejected");
  renderBanner(null, "connected"); // no banner element: nothing happens
});
