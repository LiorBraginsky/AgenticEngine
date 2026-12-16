/** The architecture map of the real repo: the loaded graph plus the contracts route table. */
import { HTTP_ROUTES } from "@agentic/contracts";
import { renderArchitectureMap } from "./architecture-map.js";
import { layout } from "./layout.js";
import { loadRepo } from "./repo-graph.js";

/** Where HTTP_ROUTES is defined, named in the map. */
export const ROUTE_TABLE_PATH = "packages/contracts/src/http-routes.ts";

export async function mapFromRepo(): Promise<string> {
  const { graph, packages, sources } = await loadRepo();
  return renderArchitectureMap({ graph, packages, layout, sources, routeTable: ROUTE_TABLE_PATH, routes: HTTP_ROUTES });
}
