import { HTTP_ROUTES } from "@agentic/contracts";
import { renderArchitectureMap } from "./architecture-map.js";
import { layout } from "./layout.js";
import { loadRepo } from "./repo-graph.js";

export const ROUTE_TABLE_PATH = "packages/contracts/src/http-routes.ts";

export async function mapFromRepo(): Promise<string> {
  const { graph, packages, sources } = await loadRepo();
  return renderArchitectureMap({ graph, packages, layout, sources, routeTable: ROUTE_TABLE_PATH, routes: HTTP_ROUTES });
}
