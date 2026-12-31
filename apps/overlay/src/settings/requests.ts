import type { SettingsApiDeps } from "./api.js";

export interface Requests {
  fetchFn: SettingsApiDeps["fetchFn"];
  isSaving(): boolean;
  takeMissed(): boolean;
}

export function watchRequests(fetchFn: SettingsApiDeps["fetchFn"]): Requests {
  const missed = new Set<string>();
  let saves = 0;
  let hasNew = false;

  async function read(url: string, init?: RequestInit): Promise<Response> {
    const { pathname } = new URL(url);
    const isMissed = (): void => {
      if (!missed.has(pathname)) hasNew = true;
      missed.add(pathname);
    };
    try {
      const res = await fetchFn(url, init);
      if (res.status >= 500) isMissed();
      else missed.delete(pathname);
      return res;
    } catch (err) {
      isMissed();
      throw err;
    }
  }

  return {
    fetchFn(url, init) {
      if ((init?.method ?? "GET") === "GET") return read(url, init);
      saves += 1;
      return fetchFn(url, init).finally(() => { saves -= 1; });
    },
    isSaving: () => saves > 0,
    takeMissed() {
      const had = hasNew;
      hasNew = false;
      return had;
    },
  };
}
