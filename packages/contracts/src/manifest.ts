/**
 * The manifest: one small `manifest.json` beside each domain folder's code, saying what the folder
 * is and which other domains it uses. The architecture test parses every manifest with this schema
 * and compares `uses` with the folder's real imports, so the card cannot drift from the code.
 */
import { z } from "zod";

/** What a folder plugs in: an Engine feature, a connection to a model vendor, or an external agent harness. */
export const MANIFEST_KINDS = ["feature", "model-connection", "harness"] as const;

export const ManifestSchema = z
  .object({
    /** The folder's name. */
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    kind: z.enum(MANIFEST_KINDS),
    /** One sentence: what the folder does for the user. */
    summary: z.string().min(1).max(160),
    /** The other domains whose code this folder imports (non-test files), sorted. */
    uses: z.array(z.string()),
  })
  .strict();
export type Manifest = z.infer<typeof ManifestSchema>;

export const MANIFEST_FILE = "manifest.json";
