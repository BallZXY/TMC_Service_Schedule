import { get, put } from "@vercel/blob";
import { metric } from "@vercel/functions";

const STATE_PATH = "tmc-service-schedule/latest-state.json";
const META_PATH = "tmc-service-schedule/meta.json";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

async function readPrivateJsonBlob(pathname) {
  try {
    const res = await get(pathname, {
      access: "private",
      useCache: false
    });
    if (!res || res.statusCode !== 200 || !res.stream) {
      return null;
    }
    const raw = await new Response(res.stream).text();
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    if (
      err &&
      (err.name === "BlobNotFoundError" ||
        String(err.message || "").toLowerCase().includes("not found"))
    ) {
      return null;
    }
    throw err;
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  const startedAt = performance.now();
  const url = new URL(request.url);
  const isMeta = url.searchParams.get("meta") === "1";

  try {
    if (isMeta) {
      const metaObj = await readPrivateJsonBlob(META_PATH);
      const updatedAt = metaObj ? Number(metaObj.updatedAt) || 0 : 0;
      metric("schedule.sync_read", 1, { mode: "meta", outcome: "success" });
      return jsonResponse({ ok: true, updatedAt });
    }

    const savedState = await readPrivateJsonBlob(STATE_PATH);
    metric("schedule.sync_read", 1, { mode: "full", outcome: "success" });
    return jsonResponse({
      ok: true,
      state: savedState ?? null
    });
  } catch (err) {
    console.error("Schedule Vercel GET error:", err);
    metric("schedule.sync_read", 1, {
      mode: isMeta ? "meta" : "full",
      outcome: "error"
    });
    return jsonResponse(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Internal server error"
      },
      500
    );
  } finally {
    metric("schedule.sync_duration_ms", performance.now() - startedAt, {
      op: isMeta ? "meta" : "get"
    });
  }
}

export async function POST(request) {
  const startedAt = performance.now();

  try {
    const rawText = await request.text();
    const payload = JSON.parse(rawText);

    if (!payload || !Array.isArray(payload.staff) || !Array.isArray(payload.rows)) {
      metric("schedule.sync_write", 1, { outcome: "invalid" });
      return jsonResponse({ ok: false, error: "Invalid schedule payload" }, 400);
    }

    const serverUpdatedAt = Date.now();
    payload.updatedAt = serverUpdatedAt;

    await Promise.all([
      put(STATE_PATH, JSON.stringify(payload), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json"
      }),
      put(META_PATH, JSON.stringify({ updatedAt: serverUpdatedAt }), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json"
      })
    ]);

    metric("schedule.sync_write", 1, { outcome: "success" });
    metric("schedule.rows_count", payload.rows.length);

    return jsonResponse({
      ok: true,
      updatedAt: serverUpdatedAt
    });
  } catch (err) {
    console.error("Schedule Vercel POST error:", err);
    metric("schedule.sync_write", 1, { outcome: "error" });
    return jsonResponse(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Internal server error"
      },
      500
    );
  } finally {
    metric("schedule.sync_duration_ms", performance.now() - startedAt, {
      op: "post"
    });
  }
}
