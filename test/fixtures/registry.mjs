import assert from "node:assert/strict";

globalThis.fetch = async (url, options) => {
  assert.equal(String(url), "https://registry.npmjs.org/wallbit-cli/latest");
  assert.equal(options.method, "GET");
  assert.equal(options.redirect, "manual");
  const headers = new Headers(options.headers);
  assert.equal(headers.get("x-api-key"), null);
  assert.equal(headers.get("authorization"), null);
  switch (process.env.MOCK_NPM) {
    case "offline":
      throw new Error("unexpected network request");
    case "unavailable":
      return new Response("unavailable", { status: 503 });
    case "prerelease":
      return Response.json({ name: "wallbit-cli", version: "99.0.0-beta.1" });
    case "unexpected":
      return Response.json({ name: "unrelated-package", version: "99.0.0" });
    default:
      return Response.json({ name: "wallbit-cli", version: process.env.MOCK_NPM });
  }
};
