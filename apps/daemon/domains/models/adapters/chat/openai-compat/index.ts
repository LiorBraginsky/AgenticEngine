import type { ChatConnection } from "../../../chat.js";
import { createOpenAICompatModelClient } from "../../openai-compat.js";

export const openaiCompatChat: ChatConnection = {
  id: "openai-compat",
  access: { kind: "endpoint" },
  create({ ref, endpoint, secret, tools }, transport) {
    if (!endpoint) throw new Error("[models] openai-compat target without an endpoint");
    return createOpenAICompatModelClient({ ...transport, ref, endpoint, secret, tools });
  },
};
