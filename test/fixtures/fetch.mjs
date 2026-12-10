import assert from "node:assert/strict";

let calls = 0;
globalThis.fetch = async (url, options) => {
  const mode = process.env.MOCK_WALLBIT;
  assert.notEqual(mode, "offline");
  assert.equal(++calls, 1);
  assert.equal(new URL(url).origin, "https://api.wallbit.io");
  assert.equal(options.redirect, "manual");
  const headers = new Headers(options.headers);
  assert.equal(headers.get("x-api-key"), "test-wallbit-key");
  assert.equal(headers.get("accept"), "application/json");
  switch (mode) {
    case "network":
      throw new Error("ECONNRESET: test-wallbit-key");
    case "redirect":
      return new Response(null, { status: 307, headers: { Location: "https://example.com/" } });
    case "auth":
      return Response.json({ message: "Invalid key: test-wallbit-key" }, { status: 401 });
    case "forbidden":
      return Response.json({ message: "The key lacks this permission" }, { status: 403 });
    case "limited":
      return Response.json({ retry_after: 42 }, { status: 429, headers: { "X-RateLimit-Reset": "1800000000" } });
    case "server":
      return new Response("<html>gateway error</html>", { status: 502 });
    case "malformed":
      return new Response("<html>unexpected page</html>", { status: 200 });
    case "empty":
      return new Response(null, { status: 204 });
    case "request-timeout":
      return new Response("timeout", { status: 408 });
    case "unrelated":
      return Response.json({ message: "An unrelated response" });
    case "redaction":
      return Response.json({ data: [{ "key-test-wallbit-key": "before test-wallbit-key after" }] });
    default: {
      if (options.body !== undefined) assert.equal(headers.get("content-type"), "application/json");
      const request = {
        url,
        method: options.method,
        body: options.body === undefined ? undefined : JSON.parse(Buffer.from(options.body))
      };
      const path = new URL(url).pathname;
      let result;
      if (path.endsWith("/trades")) {
        const { symbol, direction, order_type, amount, shares, stop_price, limit_price, time_in_force } = request.body;
        result = { data: {
          symbol, order_type, amount: mode === "size-mismatch" ? 99 : amount, shares, stop_price, limit_price, time_in_force,
          direction: mode === "mismatch" ? "SELL" : direction, status: "REQUESTED"
        } };
      } else if (path.endsWith("/operations/internal")) {
        result = {
          uuid: "88fe2270-8945-4427-83c8-1927fb19bc54",
          status: "COMPLETED",
          source_amount: mode === "size-mismatch" ? 99 : request.body.amount,
          source_currency: { code: request.body.currency },
          dest_currency: { code: mode === "currency-mismatch" ? "EUR" : request.body.currency }
        };
      } else if (options.method === "PATCH") {
        result = { data: { uuid: path.split("/").at(-2), status: mode === "mismatch" ? "ACTIVE" : request.body.status } };
      } else if (options.method === "DELETE") {
        result = { message: "API Key revoked successfully." };
      }
      return Response.json(result ? { ...result, request } : request, {
        headers: { "X-Request-Id": "test-request", "X-RateLimit-Remaining": "59" }
      });
    }
  }
};
