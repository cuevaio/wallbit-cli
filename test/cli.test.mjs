import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const mock = fileURLToPath(new URL("./fixtures/fetch.mjs", import.meta.url));
const root = "https://api.wallbit.io/api/public/v1";
const cardUuid = "550e8400-e29b-41d4-a716-446655440000";
const market = { symbol: "BRK.B", direction: "BUY", currency: "USD", order_type: "MARKET", amount: 12.5 };
const transfer = { currency: "USD", from: "DEFAULT", to: "INVESTMENT", amount: 25 };

function invoke(args, { mode = "echo", key = "test-wallbit-key", stdin } = {}) {
  const child = spawnSync(process.execPath, ["--import", mock, cli, ...args], {
    env: { ...process.env, NODE_OPTIONS: "", MOCK_WALLBIT: mode, WALLBIT_API_KEY: key },
    input: stdin,
    encoding: "utf8",
    timeout: 5000
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  assert.equal(child.status === 0 ? child.stderr : child.stdout, "");
  assert.doesNotMatch(child.stdout + child.stderr, /test-wallbit-key/);
  const output = JSON.parse(child.stdout || child.stderr);
  assert.equal(output.ok, child.status === 0);
  assert.equal(output.schemaVersion, 1);
  return { status: child.status, output };
}

const endpoints = [
  ["balance checking", "GET", "/balance/checking"],
  ["balance stocks", "GET", "/balance/stocks"],
  ["transactions list", "GET", "/transactions?page=2&limit=20&status=COMPLETED&type=TRADE&currency=USD&from_date=2024-02-29&to_date=2024-03-01&from_amount=0&to_amount=100",
    ["--page", "2", "--limit", "20", "--status", "COMPLETED", "--type", "TRADE", "--currency", "USD",
      "--from-date", "2024-02-29", "--to-date", "2024-03-01", "--from-amount", "0", "--to-amount", "100"]],
  ["fees get", "POST", "/fees", ["--type", "TRADE"], { type: "TRADE" }],
  ["account-details get", "GET", "/account-details?country=EU&currency=EUR", ["--country", "EU", "--currency", "EUR"]],
  ["wallets get", "GET", "/wallets?currency=USDC&network=solana", ["--currency", "USDC", "--network", "solana"]],
  ["rates get", "GET", "/rates?source_currency=ARS&dest_currency=USD", ["--source-currency", "ARS", "--dest-currency", "USD"]],
  ["assets get", "GET", "/assets/BRK.B", ["--symbol", "BRK.B"]],
  ["assets list", "GET", "/assets?category=ETF&search=A%26B&page=3&limit=50",
    ["--search", "A&B", "--page", "3", "--limit", "50", "--category", "ETF"]],
  ["cards list", "GET", "/cards"],
  ["trades create", "POST", "/trades", ["--input", JSON.stringify(market)], market, true],
  ["operations internal", "POST", "/operations/internal", ["--input", JSON.stringify(transfer)], transfer, true],
  ["cards update-status", "PATCH", `/cards/${cardUuid}/status`,
    ["--card-uuid", cardUuid, "--status", "SUSPENDED"], { status: "SUSPENDED" }, true],
  ["api-key revoke", "DELETE", "/api-key", [], undefined, true]
];

test("discovers exactly the 14 public operations offline", () => {
  const { output } = invoke(["commands"], { mode: "offline", key: "" });
  assert.deepEqual(output.operations.map(operation => operation.command).sort(), endpoints.map(([command]) => command).sort());
  for (const [command, method, , , , write] of endpoints) {
    const { output: description } = invoke(["describe", ...command.split(" ")], { mode: "offline", key: "" });
    assert.equal(description.method, method);
    assert.equal(description.requiresExecute, write ?? false);
    assert.equal(description.inputSchema.type, "object");
    assert.equal(description.inputSchema.additionalProperties, false);
  }
});

for (const [command, method, path, flags = [], body, write] of endpoints) {
  test(`${command} sends the documented request`, () => {
    const args = [...command.split(" "), ...flags, ...(write ? ["--execute"] : [])];
    const { status, output } = invoke(args);
    assert.equal(status, 0);
    assert.deepEqual(output.result, { url: root + path, method, ...(body === undefined ? {} : { body }) });
    assert.deepEqual(output.meta, { status: 200, requestId: "test-request", rateLimit: { remaining: "59" } });
  });
  if (write) test(`${command} needs explicit execution and previews offline`, () => {
    const args = [...command.split(" "), ...flags];
    for (const toggles of [[], ["--execute", "--dry-run"]]) {
      const { status, output } = invoke([...args, ...toggles], { mode: "offline", key: "" });
      assert.equal(status, 2);
      assert.equal(output.error.code, "EXECUTION_REQUIRED");
    }
    const { output } = invoke([...args, "--dry-run"], { mode: "offline", key: "" });
    assert.equal(output.dryRun, true);
    assert.deepEqual(output.request, { url: root + path, method, ...(body === undefined ? {} : { body }) });
  });
}

test("accepts stdin and validates conditional trade fields", () => {
  for (const order of [
    { order_type: "MARKET" },
    { order_type: "LIMIT", limit_price: 12, time_in_force: "DAY" },
    { order_type: "STOP", stop_price: 11 },
    { order_type: "STOP_LIMIT", stop_price: 11, limit_price: 10 }
  ]) {
    const body = { ...market, ...order };
    const { output } = invoke(["trades", "create", "--input", "-", "--dry-run"], {
      mode: "offline", key: "", stdin: JSON.stringify(body)
    });
    assert.deepEqual(output.request.body, body);
  }
  for (const body of [
    { ...market, shares: 1 },
    { ...market, amount: 0 },
    { ...market, order_type: "LIMIT", limit_price: 12 },
    { ...market, order_type: "STOP" },
    { ...market, order_type: "STOP_LIMIT", stop_price: 12 },
    { ...market, limit_price: 12 }
  ]) {
    const { output } = invoke(["trades", "create", "--input", JSON.stringify(body), "--execute"], { mode: "offline" });
    assert.equal(output.error.code, "INVALID_INPUT");
  }
});

test("rejects malformed requests before contacting Wallbit", () => {
  for (const args of [
    ["api-key", "revoke", "--execute", "--input", "[]"],
    ["api-key", "revoke", "--execute", "--input", '{"unused":1}'],
    ["operations", "internal", "--execute", "--input", JSON.stringify({ ...transfer, to: "DEFAULT" })],
    ["operations", "internal", "--execute", "--input", JSON.stringify({ ...transfer, amount: 1000000 })],
    ["assets", "get", "--symbol", ".."],
    ["cards", "update-status", "--card-uuid", "not-a-uuid", "--status", "ACTIVE", "--execute"],
    ["transactions", "list", "--page", "1e309"],
    ["transactions", "list", "--from-date", "2025-02-29"],
    ["transactions", "list", "--limit", "5"],
    ["transactions", "list", "--from-amount", "2", "--to-amount", "1"]
  ]) {
    const { status, output } = invoke(args, { mode: "offline", key: "" });
    assert.equal(status, 2, JSON.stringify(args));
    assert.equal(output.error.code, "INVALID_INPUT");
  }
  for (const flags of [
    ["--page", "1", "--page", "2"], ["--page", "1", "--input", "{}"], ["--execute"], ["--api-url", "https://example.com"]
  ]) {
    const { output } = invoke(["assets", "list", ...flags], { mode: "offline", key: "" });
    assert.equal(output.error.code, "USAGE");
  }
});

test("returns structured failures and preserves rate-limit hints", () => {
  const args = ["balance", "checking"];
  assert.equal(invoke(args, { key: "" }).output.error.code, "MISSING_API_KEY");
  for (const [mode, status, code] of [
    ["auth", 3, "AUTHENTICATION_FAILED"],
    ["forbidden", 3, "PERMISSION_DENIED"],
    ["limited", 4, "RATE_LIMITED"],
    ["server", 5, "API_ERROR"],
    ["redirect", 5, "API_ERROR"],
    ["network", 6, "NETWORK_ERROR"],
    ["malformed", 6, "INVALID_RESPONSE"]
  ]) {
    const result = invoke(args, { mode });
    assert.equal(result.status, status);
    assert.equal(result.output.error.code, code);
  }
  const { output } = invoke(args, { mode: "limited" });
  assert.deepEqual(output.error.details.rateLimit, { reset: "1800000000", retryAfter: 42 });
});

test("treats lost write acknowledgments as unknown outcomes", () => {
  for (const mode of ["server", "network", "malformed", "redirect"]) {
    const { status, output } = invoke(["api-key", "revoke", "--execute"], { mode });
    assert.equal(status, 7);
    assert.equal(output.error.code, "OUTCOME_UNKNOWN");
  }
});
