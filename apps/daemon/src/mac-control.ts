import type { ConnectorManager } from "../domains/connectors/index.js";
import type { ModelClient } from "../domains/models/index.js";
import { askedFor, canBeTakenBack, whatItDoes } from "../domains/providers/index.js";
import { type Screen, SEE_SCREEN } from "../domains/screen/index.js";
import type { SettingsStore } from "../domains/settings/index.js";
import type { VoiceMoment } from "../domains/voice/index.js";

interface Parts {
  approvals: ConnectorManager["approvals"];
  judge: () => ModelClient;
  screen: () => Screen | undefined;
  settings: () => SettingsStore;
}

export function wireMacControl({ approvals, judge, screen, settings }: Parts): { voiceMoment: (moment: VoiceMoment) => void; conversationOver: () => void } {
  const maySee = (): boolean => settings().get().seeScreen !== false;
  approvals.maySee = () => screen() !== undefined && maySee();
  approvals.switches = () => (screen() ? [{ ...SEE_SCREEN, isOn: maySee(), turnOn: () => settings().save({ ...settings().get(), seeScreen: true }).ok }] : []);
  approvals.canBeTakenBack = canBeTakenBack(judge);
  approvals.whatItDoes = whatItDoes(judge);
  approvals.askedFor = askedFor(judge);
  approvals.work.onChange = (state) => screen()?.controlled(state);
  approvals.work.onPlace = (rect) => screen()?.worksAt(rect);
  return {
    voiceMoment: (moment) => {
      if (moment === "began") {
        approvals.work.speechBegan();
        return screen()?.speechBegan();
      }
      approvals.work.userSpoke();
      if (moment === "over") screen()?.conversationOver();
    },
    conversationOver: () => {
      approvals.work.end();
      screen()?.conversationOver();
    },
  };
}
