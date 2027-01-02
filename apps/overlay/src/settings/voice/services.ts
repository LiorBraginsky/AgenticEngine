import { button, icon, pressRow, status } from "../../ui/index.js";
import { block, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { pageIdOf } from "../service-offer.js";
import { abilitiesOf, cloudOf, isConnected, isListed } from "./cloud-choice.js";
import { troubleOf } from "./service-trouble.js";
import type { Screen } from "./live.js";

const ROW_MARK = 22;
interface Row {
  id: string;
  label: string;
  page: string;
  problem: string;
  does?: string;
  isOwn?: boolean;
}

export function services(s: Screen): HTMLElement {
  const known = s.services.list();
  const gone = s.services.loaded() ? cloudOf(s.voice).services.filter((id) => !known.some((x) => x.id === id)) : [];
  const rows: Row[] = [
    ...known.filter((x) => isConnected(s.voice, x) || isListed(s.voice, x.id)).map((x) => ({ id: x.id, label: x.label, page: pageIdOf(s.view, x), problem: troubleOf(s.voice, x), does: abilitiesOf(x), isOwn: x.custom === true })),
    ...gone.map((id) => ({ id, label: id, page: pageIdOf(s.view, { id }), problem: "Not in this Engine version" })),
  ];
  const connect = setting("connect", button(nameOf("connect"), { kind: "link", onClick: () => s.openConnect(), attrs: { name: "connect-service" } }));
  return setting("voice-setup", block("Cloud services", rows.length === 0
    ? [h("p", { className: "hint", text: "No service is connected yet." })]
    : rows.map(({ id, label, page, problem, does = "", isOwn = false }) => pressRow({
      title: label, sub: problem === "" ? does : status(problem, "warn"), look: "door", lead: icon(isOwn ? "plug" : "wave", ROW_MARK),
      onClick: () => s.openService({ id, label }), attrs: { name: `service ${id}`, "data-service": id, "data-item": page },
    })), connect));
}
