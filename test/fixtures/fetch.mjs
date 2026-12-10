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
    default:
      if (options.body !== undefined) assert.equal(headers.get("content-type"), "application/json");
      return Response.json({
        url,
        method: options.method,
        body: options.body === undefined ? undefined : JSON.parse(Buffer.from(options.body))
      }, { headers: { "X-Request-Id": "test-request", "X-RateLimit-Remaining": "59" } });
  }
};
