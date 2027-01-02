import type { PageId } from "../page-list.js";
import { advanced } from "./advanced.js";
import { appears } from "./appears.js";
import { connectors } from "./connectors.js";
import { general } from "./general.js";
import { limits } from "./limits.js";
import { look } from "./look.js";
import { memory } from "./memory.js";
import { memorySections } from "./memory-sections.js";
import { models } from "./models.js";
import type { SettingsPage } from "./page.js";
import { permissions } from "./permissions.js";
import { connect, service, serviceData, serviceKey } from "./service.js";
import { spending } from "./spending.js";
import { addForTasks, getModels, modelTasks, thinks } from "./thinks.js";
import { voice } from "./voice.js";
import { getVoice, languages, listens, speaks, speaksFirst } from "./voice-pages.js";

export const PAGES: Readonly<Record<PageId, SettingsPage>> = { general, look, voice, memory, permissions, connectors, models, spending, presence: appears, advanced, languages, "speaks-first": speaksFirst, listens, speaks, "get-voice": getVoice, thinks, "model-tasks": modelTasks, "add-for-tasks": addForTasks, "get-models": getModels, connect, service, "service-key": serviceKey, "service-data": serviceData, limits, ...memorySections };
