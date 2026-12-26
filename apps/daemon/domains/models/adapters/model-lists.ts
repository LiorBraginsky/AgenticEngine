import type { VendorModelList } from "../types.js";
import { ANTHROPIC_MODELS } from "./anthropic.js";
import { GOOGLE_MODELS } from "./google.js";
import { OPENAI_MODELS } from "./openai.js";

export const MODEL_LISTS: Readonly<Record<string, VendorModelList>> = { anthropic: ANTHROPIC_MODELS, google: GOOGLE_MODELS, openai: OPENAI_MODELS };
