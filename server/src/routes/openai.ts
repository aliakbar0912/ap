import type { FastifyInstance } from "fastify";
import type { DiscoveryService } from "../upstream/discovery";
import type { QueueRegistry } from "../queue";
import type { RuntimeSettings } from "../config";
import { registerModelsRoute } from "./models";
import { registerChatRoute } from "./chat";
import { registerImagesRoute } from "./images";
import { registerVideoRoutes } from "./videos";
import { registerAudioRoutes } from "./audio";
import { registerAdminRoutes } from "./admin";

export interface RouteDeps {
  discovery: DiscoveryService;
  queues: QueueRegistry;
  settings: () => RuntimeSettings;
}

export function registerOpenAiRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerModelsRoute(app, deps);
  registerChatRoute(app, deps);
  registerImagesRoute(app, deps);
  registerVideoRoutes(app, deps);
  registerAudioRoutes(app, deps);
}

export function registerAllRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerOpenAiRoutes(app, deps);
  registerAdminRoutes(app, deps);
}
