import { readAuthToken } from "../daemon-auth.js";

const TOKEN_RETRY_MS = 5_000;

export async function tokenWhenReady(): Promise<string> {
  for (;;) {
    try {
      return await readAuthToken();
    } catch {
      await new Promise((again) => setTimeout(again, TOKEN_RETRY_MS));
    }
  }
}
