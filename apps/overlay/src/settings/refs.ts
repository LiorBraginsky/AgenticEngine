export interface RefParts {
  vendor: string;
  model: string;
  endpoint: string;
}

export function parseRef(raw: string | null): RefParts | null {
  if (raw === null) return null;
  const colon = raw.indexOf(":");
  if (colon <= 0) return { vendor: raw, model: "", endpoint: "" };
  const vendor = raw.slice(0, colon);
  let model = raw.slice(colon + 1);
  let endpoint = "";
  const at = model.lastIndexOf("@");
  if (at !== -1) {
    endpoint = model.slice(at + 1);
    model = model.slice(0, at);
  }
  return { vendor, model, endpoint };
}

export function needsEndpoint(vendor: string): boolean {
  return vendor === "openai-compat";
}

export function buildRef(p: RefParts): string {
  const model = p.model.trim();
  return needsEndpoint(p.vendor) ? `${p.vendor}:${model}@${p.endpoint}` : `${p.vendor}:${model}`;
}
