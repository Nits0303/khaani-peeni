/* Sprint 20 perf spot-check runner.
 * Usage:
 *   PERF_TOKEN=<jwt> node scripts/perf-check.cjs
 * Optional:
 *   PERF_BASE_URL=http://127.0.0.1:3000
 *   PERF_ORDER_ID=123
 */
const baseUrl = process.env.PERF_BASE_URL || "http://127.0.0.1:3000";
const token = process.env.PERF_TOKEN || "";
const orderId = process.env.PERF_ORDER_ID || "";

const headers = { "Content-Type": "application/json" };
if (token) {
  headers.Authorization = `Bearer ${token}`;
}

const nowYmd = () => new Date().toISOString().slice(0, 10);

async function timed(name, fn) {
  const t0 = performance.now();
  try {
    const result = await fn();
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    console.log(`${name}: ${ms} ms`, result ? `(${result})` : "");
  } catch (e) {
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    const msg = e instanceof Error ? e.message : String(e);
    console.log(`${name}: FAILED in ${ms} ms -> ${msg}`);
  }
}

async function json(path, init = {}) {
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText} ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function run() {
  console.log(`Perf check base URL: ${baseUrl}`);
  if (!token) {
    console.log("No PERF_TOKEN set; authenticated endpoints will likely fail.");
  }
  const today = nowYmd();
  await timed("GET /api/menu/pos-data", async () => {
    await json("/api/menu/pos-data");
    return "cold-ish";
  });
  await timed("GET /api/menu/pos-data (warm)", async () => {
    await json("/api/menu/pos-data");
    return "warm";
  });
  await timed("GET /api/receipts", async () => {
    await json(`/api/receipts?date_from=${today}&date_to=${today}&page=1&limit=25`);
  });
  await timed("GET /api/analytics/overview", async () => {
    await json(`/api/analytics/overview?date_from=${today}&date_to=${today}`);
    return "cold-ish";
  });
  await timed("GET /api/analytics/overview (warm)", async () => {
    await json(`/api/analytics/overview?date_from=${today}&date_to=${today}`);
    return "warm";
  });
  await timed("GET /api/dashboard/summary", async () => {
    await json("/api/dashboard/summary?date=today");
  });
  if (orderId) {
    await timed("POST /api/orders/:id/kot", async () => {
      await json(`/api/orders/${orderId}/kot`, { method: "POST", body: JSON.stringify({}) });
    });
    await timed("POST /api/orders/:id/bill", async () => {
      await json(`/api/orders/${orderId}/bill`, { method: "POST", body: JSON.stringify({}) });
    });
  } else {
    console.log("PERF_ORDER_ID not set; skipped KOT and bill write-path checks.");
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
