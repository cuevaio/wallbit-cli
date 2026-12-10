import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../alerts/nvda-drop.automation.js", import.meta.url), "utf8");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = new AsyncFunction("input", "fetch", source);
const normalRun = Date.parse("2026-12-10T15:00:00Z");
const start = Date.parse("2026-12-10T14:30:00Z") / 1000;
const end = Date.parse("2026-12-10T21:00:00Z") / 1000;
const topic = "nvda-0123456789abcdef0123456789abcdef";

function runAlert({ now = normalRun, args = { topic }, state = null, quote = {}, pushStatus = 200 } = {}) {
  const requests = [];
  const pending = run({ now, args, state }, async (url, options) => {
    requests.push({ url, ...options });
    if (url === `https://ntfy.sh/${topic}`) return new Response("{}", { status: pushStatus });
    assert.match(url, /^https:\/\/query1\.finance\.yahoo\.com\/v8\/finance\/chart\/NVDA\?/);
    return Response.json({ chart: { result: [{ meta: {
      symbol: "NVDA", currency: "USD", range: "1d", regularMarketPrice: 97,
      chartPreviousClose: 100, regularMarketTime: normalRun / 1000 - 30,
      currentTradingPeriod: { regular: { start, end } }, ...quote
    } }] } });
  });
  return { requests, pending };
}

test("a fresh quote at the threshold sends a single push and records the trading date", async () => {
  const { requests, pending } = runAlert();
  const result = await pending;
  assert.deepEqual(result, { state: { lastAlertDay: "2026-12-10" } });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, "POST");
  assert.match(requests[1].body, /down 3\.00% to \$97\.00/);
  assert.match(requests[1].body, /10:00 AM ET|9:59 AM ET/);
  const subsequent = runAlert({ state: result.state });
  assert.equal(await subsequent.pending, undefined);
  assert.equal(subsequent.requests.length, 0);
});

test("a smaller drop stays quiet and changing the threshold changes the decision", async () => {
  const smaller = runAlert({ quote: { regularMarketPrice: 97.01 } });
  assert.equal(await smaller.pending, undefined);
  assert.equal(smaller.requests.length, 1);
  const custom = runAlert({ args: { topic, thresholdPercent: 2 }, quote: { regularMarketPrice: 97.01 } });
  assert.ok((await custom.pending).state);
  assert.equal(custom.requests.length, 2);
});

test("stale, after-hours, and prior-session quotes are ignored", async () => {
  for (const config of [
    { quote: { regularMarketTime: normalRun / 1000 - 21 * 60 } },
    { now: Date.parse("2026-12-10T21:05:00Z"), quote: { regularMarketTime: end + 60 } },
    { quote: { currentTradingPeriod: { regular: { start: start - 86400, end: end - 86400 } } } }
  ]) {
    const check = runAlert(config);
    assert.equal(await check.pending, undefined);
    assert.equal(check.requests.length, 1);
  }
  const weekend = runAlert({ now: Date.parse("2026-12-12T15:00:00Z") });
  assert.equal(await weekend.pending, undefined);
  assert.equal(weekend.requests.length, 0);
});

test("a delivery failure leaves the alert eligible to retry and malformed data never sends", async () => {
  const failed = runAlert({ pushStatus: 503 });
  await assert.rejects(failed.pending, /ntfy did not accept/);
  const malformed = runAlert({ quote: { chartPreviousClose: 0 } });
  await assert.rejects(malformed.pending, /did not return a usable/);
  assert.equal(malformed.requests.length, 1);
});
