import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";

const STORE_NAME = "tmc-service-schedule";
const STATE_KEY = "latest-state";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

export default async (req: Request, _context: Context) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const url = new URL(req.url);

    if (req.method === "GET") {
      if (url.searchParams.get("meta") === "1") {
        const meta = await store.getMetadata(STATE_KEY, { consistency: "strong" });
        const updatedAt = meta && meta.metadata ? Number(meta.metadata.updatedAt) || 0 : 0;
        return jsonResponse({ ok: true, updatedAt });
      }

      const savedState = await store.get(STATE_KEY, {
        type: "json",
        consistency: "strong"
      });

      return jsonResponse({
        ok: true,
        state: savedState ?? null
      });
    }

    if (req.method === "POST") {
      const rawText = await req.text();
      const payload = JSON.parse(rawText);

      if (!payload || !Array.isArray(payload.staff) || !Array.isArray(payload.rows)) {
        return jsonResponse({ ok: false, error: "Invalid schedule payload" }, 400);
      }

      const serverUpdatedAt = Date.now();
      payload.updatedAt = serverUpdatedAt;

      await store.setJSON(STATE_KEY, payload, {
        metadata: { updatedAt: serverUpdatedAt }
      });

      return jsonResponse({
        ok: true,
        updatedAt: serverUpdatedAt
      });
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  } catch (err) {
    console.error("Schedule cloud API error:", err);
    return jsonResponse(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Internal server error"
      },
      500
    );
  }
};

export const config: Config = {
  path: "/api/schedule"
};
