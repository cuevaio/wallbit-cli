import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const mock = fileURLToPath(new URL("./fixtures/fetch.mjs", import.meta.url));
const root = "https://api.wallbit.io/api/public/v1";
const cardUuid = "550e8400-e29b-41d4-a716-446655440000";
const market = { symbol: "BRK.B", direction: "BUY", currency: "USD", order_type: "MARKET", amount: 12.5 };
const transfer = { currency: "USD", from: "DEFAULT", to: "INVESTMENT", amount: 25 };

function invoke(args, { mode = "echo", key = "test-wallbit-key", keyFile, readOnly, stdin } = {}) {
  const child = spawnSync(process.execPath, ["--import", mock, cli, ...args], {
    env: { ...process.env, NODE_OPTIONS: "", MOCK_WALLBIT: mode, WALLBIT_API_KEY: key ?? undefined,
      WALLBIT_API_KEY_FILE: keyFile, WALLBIT_READ_ONLY: readOnly },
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
    const request = write ? output.result.request : output.result;
    assert.deepEqual(request, { url: root + path, method, ...(body === undefined ? {} : { body }) });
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
  for (const mode of ["server", "network", "malformed", "redirect", "empty", "request-timeout", "unrelated"]) {
    const { status, output } = invoke(["api-key", "revoke", "--execute"], { mode });
    assert.equal(status, 7);
    assert.equal(output.error.code, "OUTCOME_UNKNOWN");
  }
});

test("requires a matching write receipt without treating a pending order as filled", () => {
  const trade = ["trades", "create", "--input", JSON.stringify(market), "--execute"];
  const card = ["cards", "update-status", "--card-uuid", cardUuid, "--status", "SUSPENDED", "--execute"];
  const movement = ["operations", "internal", "--input", JSON.stringify(transfer), "--execute"];
  assert.equal(invoke(trade).output.result.data.status, "REQUESTED");
  assert.equal(invoke(card).output.result.data.status, "SUSPENDED");
  assert.equal(invoke(movement).output.result.status, "COMPLETED");
  for (const [args, mode] of [
    [trade, "mismatch"], [trade, "size-mismatch"], [card, "mismatch"],
    [movement, "size-mismatch"], [movement, "currency-mismatch"]
  ]) {
    const { status, output } = invoke(args, { mode });
    assert.equal(status, 7);
    assert.equal(output.error.code, "OUTCOME_UNKNOWN");
  }
});

test("redacts the literal API key from nested values and keys in a successful response", () => {
  const { output } = invoke(["balance", "checking"], { mode: "redaction" });
  assert.deepEqual(output.result, { data: [{ "key-[redacted]": "before [redacted] after" }] });
});

test("loads the key from a private file without exposing its path; direct input takes precedence", async t => {
  const scratch = await mkdtemp(join(tmpdir(), "wallbit-key-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const file = join(scratch, "key");
  await writeFile(file, "test-wallbit-key\r\n", { mode: 0o600 });
  const args = ["balance", "checking"];
  assert.equal(invoke(args, { key: null, keyFile: file }).output.ok, true);
  assert.equal(invoke(args, { keyFile: join(scratch, "missing") }).output.ok, true);
  const missing = invoke(args, { key: null, keyFile: join(scratch, "missing") }).output;
  assert.equal(missing.error.code, "MISSING_API_KEY");
  assert.doesNotMatch(missing.error.message, /wallbit-key-test/);
  await writeFile(file, "a".repeat(4097));
  assert.equal(invoke(args, { key: null, keyFile: file }).output.error.code, "MISSING_API_KEY");
});

test("read-only mode blocks every live write before authentication but still allows previews and fee reads", () => {
  for (const [command, , , flags = [], , write] of endpoints) {
    if (!write) continue;
    const args = [...command.split(" "), ...flags];
    const { status, output } = invoke([...args, "--execute"], { key: null, mode: "offline", readOnly: "1" });
    assert.equal(status, 3);
    assert.equal(output.error.code, "READ_ONLY");
    assert.equal(invoke([...args, "--dry-run"], { key: null, mode: "offline", readOnly: "1" }).output.dryRun, true);
  }
  assert.equal(invoke(["fees", "get", "--type", "TRADE"], { readOnly: "1" }).output.ok, true);
});
