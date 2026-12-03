import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";
import { weatherEndpoint } from "../lib/weather-service.mjs";
import { predictionEndpoint } from "../lib/llm-service.mjs";
import { terrainTileEndpoint } from "../lib/terrain-service.mjs";
import { openMeteoEndpoint } from "../lib/open-meteo-service.mjs";
import { landCoverEndpoint } from "../lib/land-cover-service.mjs";
import { landCoverGridEndpoint } from "../lib/land-cover-grid-service.mjs";
import { buildingsEndpoint } from "../lib/building-service.mjs";
import { roadsEndpoint } from "../lib/road-service.mjs";
import { landfireEndpoint } from "../lib/landfire-service.mjs";

const worker = {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    if (new URL(request.url).pathname === "/api/buildings") return buildingsEndpoint(request);
    if (new URL(request.url).pathname === "/api/roads") return roadsEndpoint(request);
    if (new URL(request.url).pathname === "/api/land-cover/grid") return landCoverGridEndpoint(request);
    if (new URL(request.url).pathname === "/api/land-cover") return landCoverEndpoint(request);
    if (new URL(request.url).pathname === "/api/landfire") return landfireEndpoint(request);
    if (["/api/open-meteo", "/api/open-meteo/search"].includes(new URL(request.url).pathname)) return openMeteoEndpoint(request);
    if (new URL(request.url).pathname.startsWith("/api/terrain/")) return terrainTileEndpoint(request);
    if (new URL(request.url).pathname === "/api/config") {
      if (request.method !== "GET") return new Response(null, { status: 405 });
      return Response.json({ weatherConfigured: Boolean((env as { WEATHERAPI_KEY?: string }).WEATHERAPI_KEY) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (new URL(request.url).pathname === "/api/weather") {
      return weatherEndpoint(request, env as { WEATHERAPI_KEY?: string });
    }
    if (new URL(request.url).pathname === "/api/predict") {
      return predictionEndpoint(request, env as { HF_TOKEN?: string });
    }
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx));
  },
};

export default worker;
