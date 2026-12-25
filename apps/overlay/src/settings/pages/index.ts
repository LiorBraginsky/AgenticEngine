import type { PageId } from "../page-list.js";
import { advanced } from "./advanced.js";
import { connectors } from "./connectors.js";
import { general } from "./general.js";
import { limits } from "./limits.js";
import { look } from "./look.js";
import { memory } from "./memory.js";
import { models } from "./models.js";
import type { SettingsPage } from "./page.js";
import { tasks } from "./tasks.js";
import { usage } from "./usage.js";
import { voice } from "./voice.js";
import { voiceModels } from "./voice-models.js";

export const PAGES: Readonly<Record<PageId, SettingsPage>> = { general, look, voice, models, connectors, memory, tasks, usage, limits, advanced, "voice-models": voiceModels };
