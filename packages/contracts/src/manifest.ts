import { z } from "zod";

export const MANIFEST_KINDS = ["feature", "model-connection", "harness"] as const;

export const ManifestSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    kind: z.enum(MANIFEST_KINDS),
    summary: z.string().min(1).max(160),
    uses: z.array(z.string()),
  })
  .strict();
export type Manifest = z.infer<typeof ManifestSchema>;

export const MANIFEST_FILE = "manifest.json";
