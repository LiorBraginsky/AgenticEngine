import { parsePresencePref } from "../../presence/prefs.js";
import { lookChoice } from "../look-choice.js";
import type { SettingsPage } from "./page.js";

export const appears: SettingsPage = {
  mount(host, { controller }) {
    const choice = lookChoice({ edit: (mutate) => controller().edit(mutate) });
    host.append(choice.el);
    return {
      onDraft: ({ presence }) => choice.show(parsePresencePref(presence)),
      onOpen: choice.open,
      onLeave: choice.leave,
    };
  },
};
