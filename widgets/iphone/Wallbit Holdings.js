// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-green; icon-glyph: chart-line;

const endpoint = "https://api.wallbit.io/api/public/v1/balance/stocks";
const connectionKey = "io.cueva.wallbit-holdings.connection.v1";
const cacheKey = "io.cueva.wallbit-holdings.snapshot.v1";
const minute = 60_000;
const keyPattern = /^[\x21-\x7e]+$/;
const tickerPattern = /^[A-Z0-9._+^=/-]{1,24}$/;
const rowLimits = { small: 3, medium: 4, large: 10, extraLarge: 10 };

const sharesFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function formatShares(shares) {
  return shares < 0.000001 ? `<${sharesFormat.format(0.000001)}` : sharesFormat.format(shares);
}

function formatUpdated(at) {
  const date = new Date(at);
  if (date.toDateString() !== new Date().toDateString()) return dateFormat.format(date);
  return timeFormat.format(date);
}

function holdingsFrom(payload) {
  if (!Array.isArray(payload?.data)) throw new Error("response");
  const totals = new Map();
  for (const position of payload.data) {
    const symbol = typeof position?.symbol === "string" ? position.symbol.trim().toUpperCase() : "";
    if (symbol === "USD") continue;
    const raw = position?.shares;
    const shares = typeof raw === "number" ? raw :
      typeof raw === "string" && /^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (!tickerPattern.test(symbol) || !Number.isFinite(shares) || shares < 0) throw new Error("response");
    if (shares === 0) continue;
    const total = (totals.get(symbol) ?? 0) + shares;
    if (!Number.isFinite(total)) throw new Error("response");
    totals.set(symbol, total);
  }
  return [...totals].map(([symbol, shares]) => ({ symbol, shares }))
    .sort((left, right) => left.symbol.localeCompare(right.symbol));
}

function saved(key) {
  try {
    return Keychain.contains(key) ? JSON.parse(Keychain.get(key)) : null;
  } catch {
    return null;
  }
}

function connection() {
  const value = saved(connectionKey);
  return typeof value?.id === "string" && typeof value.key === "string" && keyPattern.test(value.key)
    ? value : null;
}

function cached(id) {
  const value = saved(cacheKey);
  if (value?.id !== id || typeof value.at !== "number") return null;
  const age = Date.now() - value?.at;
  if (!Number.isFinite(age) || age < 0 || age > 2 * 24 * 60 * minute) return null;
  try {
    return { at: value.at, positions: holdingsFrom({ data: value.positions }) };
  } catch {
    return null;
  }
}

function saveSnapshot(id, snapshot) {
  try {
    Keychain.set(cacheKey, JSON.stringify({ id, ...snapshot }));
  } catch {
    // A Keychain cache failure should not discard an otherwise fresh response.
  }
}

async function fetchHoldings(key) {
  const request = new Request(endpoint);
  request.method = "GET";
  request.headers = { Accept: "application/json", "X-API-Key": key };
  request.timeoutInterval = 8;
  request.onRedirect = () => null;
  let body;
  try {
    body = await request.loadString();
  } catch {
    // Some request failures still supply an HTTP response.
  }
  const status = request.response?.statusCode;
  if (status === 401 || status === 403) throw new Error("authorization");
  if (status !== 200 || typeof body !== "string") throw new Error("unavailable");
  return { positions: holdingsFrom(JSON.parse(body)), at: Date.now() };
}

async function loadPortfolio(useCache) {
  const account = connection();
  if (!account) return { issue: "setup" };
  const last = cached(account.id);
  if (useCache && last && Date.now() - last.at < 5 * minute) return { snapshot: last };
  let snapshot;
  try {
    snapshot = await fetchHoldings(account.key);
  } catch (error) {
    if (connection()?.id !== account.id) return { issue: "setup" };
    if (error.message === "authorization") {
      if (last) saveSnapshot(account.id, { at: 0, positions: [] });
      return { issue: "authorization" };
    }
    return last ? { snapshot: last, stale: true } : { issue: "unavailable" };
  }
  if (connection()?.id !== account.id) return { issue: "setup" };
  saveSnapshot(account.id, snapshot);
  return { snapshot };
}

const issues = {
  setup: ["Connect Wallbit", "Run Wallbit Holdings in Scriptable to enter your read-only key."],
  authorization: ["Reconnect Wallbit", "Wallbit rejected this key. Run the script to enter a valid read-only key."],
  unavailable: ["Couldn’t refresh", "Holdings are temporarily unavailable. Tap to try again."]
};

function makeWidget(view) {
  const widget = new ListWidget();
  const limit = rowLimits[config.widgetFamily] ?? rowLimits.medium;
  const compact = config.widgetFamily === "small";
  const ink = Color.dynamic(new Color("#17251D"), new Color("#EAF5EB"));
  const quiet = Color.dynamic(new Color("#4D6153"), new Color("#A9BFAF"));
  const accent = Color.dynamic(new Color("#246447"), new Color("#A1DEB6"));
  widget.backgroundColor = Color.dynamic(new Color("#F0F7F0"), new Color("#142119"));
  widget.setPadding(12, 14, 12, 14);
  widget.url = URLScheme.forRunningScript();
  widget.refreshAfterDate = new Date(Date.now() + (view.stale || view.issue === "unavailable" ? 15 : 30) * minute);

  function label(parent, value, font, color, lines = 1) {
    const text = parent.addText(value);
    text.font = font;
    text.textColor = color;
    text.lineLimit = lines;
    text.minimumScaleFactor = 0.72;
    return text;
  }

  const header = widget.addStack();
  header.centerAlignContent();
  label(header, "Investments", Font.boldSystemFont(18), accent);
  header.addSpacer(8);
  if (!compact && view.snapshot?.positions.length) {
    header.addSpacer();
    label(header, "Shares", Font.mediumSystemFont(12), quiet);
  }
  widget.addSpacer(6);

  if (view.issue) {
    widget.addSpacer();
    const [title, description] = issues[view.issue];
    label(widget, title, Font.semiboldSystemFont(15), ink);
    widget.addSpacer(4);
    label(widget, description, Font.systemFont(11), quiet, 3);
    widget.addSpacer();
    return widget;
  }

  const { positions, at } = view.snapshot;
  if (positions.length === 0) {
    widget.addSpacer();
    label(widget, "No holdings", Font.semiboldSystemFont(15), ink);
    widget.addSpacer(4);
    label(widget, "No stocks or ETFs were listed at the last refresh.", Font.systemFont(11), quiet, 3);
  } else {
    const rows = widget.addStack();
    rows.layoutVertically();
    rows.spacing = compact ? 2 : 3;
    for (const { symbol, shares } of positions.slice(0, limit)) {
      const row = rows.addStack();
      row.centerAlignContent();
      label(row, symbol, Font.semiboldSystemFont(14), ink);
      row.addSpacer();
      label(row, formatShares(shares), Font.mediumMonospacedSystemFont(13), ink);
    }
  }
  widget.addSpacer();

  const footer = widget.addStack();
  const freshness = view.stale ? "Cached" : "Updated";
  label(footer, `${freshness} ${formatUpdated(at)}`, Font.systemFont(10), quiet);
  if (positions.length > limit) {
    footer.addSpacer();
    label(footer, `+${positions.length - limit}`, Font.semiboldSystemFont(10), accent);
  }
  return widget;
}

async function alertMessage(title, message) {
  const notice = new Alert();
  notice.title = title;
  notice.message = message;
  notice.addAction("OK");
  await notice.presentAlert();
}

async function connect() {
  const prompt = new Alert();
  prompt.title = "Connect Wallbit";
  prompt.message = "Enter a read-only API key from Wallbit → Settings → API Keys.";
  prompt.addSecureTextField("Read-only API key");
  prompt.addAction("Connect");
  prompt.addCancelAction("Cancel");
  if (await prompt.presentAlert() !== 0) return false;
  const key = prompt.textFieldValue(0).trim();
  if (!keyPattern.test(key)) {
    await alertMessage("Check your key", "Enter the API key without spaces.");
    return false;
  }
  try {
    const snapshot = await fetchHoldings(key);
    const id = UUID.string();
    Keychain.set(connectionKey, JSON.stringify({ key, id }));
    saveSnapshot(id, snapshot);
    return true;
  } catch (error) {
    const [title, message] = issues[error.message] ?? issues.unavailable;
    await alertMessage(title, message);
    return false;
  }
}

async function presentPortfolio(view) {
  const table = new UITable();
  const header = new UITableRow();
  header.isHeader = true;
  if (view.snapshot) {
    const count = view.snapshot.positions.length;
    const freshness = view.stale ? "Cached" : "Updated";
    header.addText("Wallbit investments", `${count} ${count === 1 ? "position" : "positions"} · ${freshness} ${formatUpdated(view.snapshot.at)}`);
  } else {
    header.addText(...issues[view.issue]);
  }
  table.addRow(header);

  let next;
  const settings = new UITableRow();
  for (const [title, action] of [["Refresh", "refresh"], ["Change key", "connect"], ["Disconnect", "disconnect"]]) {
    const button = settings.addButton(title);
    button.dismissOnTap = true;
    button.onTap = () => { next = action; };
  }
  table.addRow(settings);

  for (const { symbol, shares } of view.snapshot?.positions ?? []) {
    const row = new UITableRow();
    row.addText(symbol);
    row.addText(`${formatShares(shares)} ${shares === 1 ? "share" : "shares"}`).rightAligned();
    table.addRow(row);
  }
  await table.present();
  return next;
}

async function run() {
  if (config.runsInWidget) {
    // Never expose holdings in Lock Screen widgets.
    if (!Object.prototype.hasOwnProperty.call(rowLimits, config.widgetFamily)) {
      const widget = new ListWidget();
      widget.addText("Wallbit");
      widget.url = URLScheme.forRunningScript();
      Script.setWidget(widget);
      return;
    }
    Script.setWidget(makeWidget(await loadPortfolio(true)));
    return;
  }

  let useCache = false;
  if (!connection()) {
    if (!await connect()) return;
    useCache = true;
  }
  for (;;) {
    const action = await presentPortfolio(await loadPortfolio(useCache));
    if (!action) return;
    useCache = action !== "refresh";
    if (action === "connect") await connect();
    if (action === "disconnect") {
      const prompt = new Alert();
      prompt.title = "Disconnect on this iPhone?";
      prompt.message = "This removes the saved key and holdings from Scriptable. The Wallbit key stays active.";
      prompt.addDestructiveAction("Disconnect");
      prompt.addCancelAction("Cancel");
      if (await prompt.presentAlert() === 0) {
        for (const key of [connectionKey, cacheKey]) {
          if (Keychain.contains(key)) Keychain.remove(key);
        }
        return;
      }
    }
  }
}

await run();
Script.complete();
