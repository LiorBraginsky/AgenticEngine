/** The projects domain's door: everything code outside the domain may import from it. */
export { OPEN_PROJECT_TOOL, PROJECTS_LIST_TOOL } from "./projects-tool.js";
export type { ProjectsTool } from "./projects-tool.js";
export { PROJECTS_FILENAME } from "./registry.js";
export { createProjectWorkers } from "./setup.js";
