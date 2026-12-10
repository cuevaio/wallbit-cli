import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../widgets/iphone/Wallbit Holdings.js", import.meta.url), "utf8");
const connectionKey = "io.cueva.wallbit-holdings.connection.v1";
const cacheKey = "io.cueva.wallbit-holdings.snapshot.v1";
const settings = { key: "fixture-key", id: "fixture-id" };
const portfolio = { data: [
  { symbol: "USD", shares: 321 },
  { symbol: "VOO", shares: "1.25" },
  { symbol: "TSLA", shares: 2 },
  { symbol: "aapl", shares: 0.002 },
  { symbol: "AAPL", shares: 0.008 },
  { symbol: "NVDA", shares: 0 },
  { symbol: "BRK.B", shares: 1 }
] };

function keychain(snapshot) {
  return new Map([
    [connectionKey, JSON.stringify(settings)],
    ...(snapshot ? [[cacheKey, JSON.stringify({ id: settings.id, ...snapshot })]] : [])
  ]);
}

async function execute({
  family = "small", runsInWidget = true, stored = new Map(), status = 200, payload = portfolio, actions = []
} = {}) {
  const texts = [];
  let requests = 0;
  let secureFields = 0;
  let widget;
  let completed = false;
  class Stack {
    addStack() { return new Stack(); }
    addText(value, subtitle) {
      texts.push(...[value, subtitle].filter(part => part !== undefined));
      return { rightAligned() {} };
    }
    centerAlignContent() {}
    layoutVertically() {}
    addSpacer() {}
  }
  class ListWidget extends Stack {
    setPadding() {}
  }
  class Alert {
    addSecureTextField() { secureFields++; }
    addAction() {}
    addCancelAction() {}
    addDestructiveAction() {}
    textFieldValue() { return this.key; }
    async presentAlert() {
      const action = actions.shift() ?? {};
      this.key = action.key;
      return action.index ?? -1;
    }
  }
  class Request {
    constructor(url) {
      assert.equal(url, "https://api.wallbit.io/api/public/v1/balance/stocks");
    }
    async loadString() {
      requests++;
      assert.equal(this.method, "GET");
      assert.equal(this.headers["X-API-Key"], settings.key);
      assert.equal(this.onRedirect(), null);
      assert.equal(this.timeoutInterval, 8);
      if (status === null) throw new Error("offline");
      this.response = { statusCode: status };
      return JSON.stringify(payload);
    }
  }
  const runtime = {
    config: { runsInWidget, widgetFamily: family },
    Script: { setWidget(value) { widget = value; }, complete() { completed = true; } },
    ListWidget, Alert, Request,
    Keychain: {
      contains: key => stored.has(key),
      get: key => stored.get(key),
      set: (key, value) => stored.set(key, value),
      remove: key => stored.delete(key)
    },
    Color: class { static dynamic() {} },
    Font: {
      boldSystemFont() {},
      semiboldSystemFont() {},
      mediumSystemFont() {},
      mediumMonospacedSystemFont() {},
      systemFont() {}
    },
    UITable: class { addRow() {} async present() {} },
    UITableRow: class extends Stack { addButton() { return {}; } },
    URLScheme: { forRunningScript: () => "scriptable:///run/Wallbit%20Holdings" },
    UUID: { string: () => settings.id }
  };
  await runInNewContext(`(async () => {\n${source}\n})()`, runtime, { filename: "Wallbit Holdings.js" });
  assert.equal(completed, true);
  assert.equal(texts.some(text => text.includes(settings.key)), false);
  return { texts, requests, secureFields, widget, stored };
}

test("small widget shows sorted positions, shares and overflow without cash", async () => {
  const { texts, requests, widget } = await execute({ stored: keychain() });
  assert.equal(requests, 1);
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
  assert.deepEqual(texts.slice(0, 7), ["Investments", "AAPL", number.format(0.01), "BRK.B", number.format(1), "TSLA", number.format(2)]);
  assert.ok(texts.includes("+1"));
  assert.ok(texts.some(text => text.startsWith("Updated ")));
  assert.equal(widget.url, "scriptable:///run/Wallbit%20Holdings");
});

test("setup and Lock Screen render without fetching or disclosing data", async () => {
  const setup = await execute();
  assert.equal(setup.requests, 0);
  assert.ok(setup.texts.includes("Connect Wallbit"));
  const locked = await execute({ family: "accessoryRectangular", stored: keychain() });
  assert.equal(locked.requests, 0);
  assert.deepEqual(locked.texts, ["Wallbit"]);
});

test("setup checks the key before storing it and shows every position in the app", async () => {
  const view = await execute({ runsInWidget: false, actions: [{ index: 0, key: settings.key }] });
  assert.equal(view.secureFields, 1);
  assert.equal(view.requests, 1);
  assert.equal(JSON.parse(view.stored.get(connectionKey)).id, settings.id);
  assert.ok(view.texts.includes("VOO"));
  const rejected = await execute({ runsInWidget: false, status: 401, actions: [{ index: 0, key: settings.key }] });
  assert.equal(rejected.stored.has(connectionKey), false);
});

test("offline and invalid responses show marked cache, while invalid keys hide it", async () => {
  const positions = [{ symbol: "VOO", shares: 1 }];
  const snapshot = { positions, at: Date.now() - 10 * 60_000 };
  for (const options of [{ status: null }, { payload: { data: [{ symbol: "AAPL", shares: null }] } }]) {
    const view = await execute({ stored: keychain(snapshot), ...options });
    assert.ok(view.texts.includes("VOO"));
    assert.ok(view.texts.some(text => text.startsWith("Cached ")));
  }
  const stored = keychain({ positions, at: Date.now() - 60_000 });
  const rejected = await execute({ runsInWidget: false, stored, status: 403 });
  assert.ok(rejected.texts.includes("Reconnect Wallbit"));
  assert.ok(!rejected.texts.includes("VOO"));
  const offline = await execute({ stored, status: null });
  assert.ok(!offline.texts.includes("VOO"));
});
