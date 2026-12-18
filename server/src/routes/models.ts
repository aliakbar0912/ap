import type { FastifyInstance } from "fastify";
import { listEnabledModels } from "../upstream/catalog";
import { requireApiKey } from "./common";
import { recordLog, type RouteDeps } from "./helpers";

export function registerModelsRoute(app: FastifyInstance, deps: RouteDeps): void {
  app.get("/v1/models", async (request, reply) => {
    if (!requireApiKey(request, reply)) return;
    const rows = listEnabledModels();
    recordLog(request, { endpoint: "/v1/models", model: null, status: 200 });
    return {
      object: "list",
      data: rows.map((row) => ({
        id: row.id,
        object: "model",
        created: Math.floor(row.updated_at / 1000) || 0,
        owned_by: row.source === "veoaifree" ? "veoaifree-bridge" : "authorized-provider",
        permission: [],
        root: true,
        parent: null,
        metadata: {
          family: row.family,
          display_name: row.display_name,
          thinking: row.id.endsWith("-thinking") ? false : Boolean(JSON.parse(row.capabilities || "{}").thinking),
          capabilities: JSON.parse(row.capabilities || "{}")
        }
      }))
    };
  });
  void deps;
}
