import type { Segment } from "../ui/index.js";
import type { EndpointProfile } from "./types.js";

export const SERVER_TYPES: readonly Segment<EndpointProfile>[] = [{ value: "ollama", label: "Ollama" }, { value: "generic", label: "OpenAI-compatible" }];
