export type KeyCheck = "works" | "refused" | "unknown";

export async function checkOpenRouterKey(key: string, ask: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<KeyCheck> {
  try {
    const res = await ask("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(10_000) });
    await res.body?.cancel();
    return res.ok ? "works" : res.status === 401 ? "refused" : "unknown";
  } catch {
    return "unknown";
  }
}
