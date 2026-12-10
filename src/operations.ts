import { Schema } from "effect";

export const origin = "https://api.wallbit.io";
const prefix = "/api/public/v1";
type Value = string | number;
type Input = Readonly<Record<string, Value | undefined>>;
type Method = "GET" | "POST" | "PATCH" | "DELETE";

type Acknowledges = (result: unknown, input: Input) => boolean;

type Operation = {
  readonly command: string;
  readonly method: Method;
  readonly path: string;
  readonly title: string;
  readonly scope: "read" | "trade" | "any" | "unspecified";
  readonly input: Schema.ConstraintDecoder<Input>;
  readonly send?: "body" | "query";
  readonly notes?: string;
  readonly pagination?: { readonly items: string; readonly metadata: string };
} & (
  | { readonly effect: "read"; readonly acknowledges?: never }
  | { readonly effect: "trade" | "move-funds" | "update-card" | "revoke-key"; readonly acknowledges: Acknowledges }
);

const empty = Schema.Record(Schema.String, Schema.Never);
const text = Schema.String.check(Schema.isPattern(/\S/u, { message: "Must not be blank" }));
const symbol = Schema.String.check(
  Schema.isPattern(/^(?!\.{1,2}$)[A-Za-z0-9._^=+-]+$/u, {
    message: "Expected an asset ticker such as AAPL or BRK.B"
  })
);
const code = text.annotate({ description: "Wallbit currency code, for example USD" });
const date = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter(value => {
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(`${value}T`);
  }, { message: "Expected a calendar date in YYYY-MM-DD format", toJsonSchema: () => [{ format: "date" }, true] })
);
const page = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const positive = Schema.Finite.check(Schema.isGreaterThan(0));
const nonnegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const account = Schema.Literals(["DEFAULT", "INVESTMENT"]);
const direction = Schema.Literals(["BUY", "SELL"]);
const orderType = Schema.Literals(["MARKET", "LIMIT", "STOP", "STOP_LIMIT"]);
const cardStatus = Schema.Literals(["ACTIVE", "SUSPENDED"]);
const uuid = Schema.String.check(Schema.isUUID());
const transactionCurrencies = [
  "USD", "EUR", "ARS", "MXN", "USDC", "USDT", "BOB", "COP",
  "PEN", "DOP", "BRL", "PHP", "CLP", "GTQ", "PAB", "CRC"
] as const;
const categories = [
  "MOST_POPULAR", "ETF", "DIVIDENDS", "TECHNOLOGY", "HEALTH", "CONSUMER_GOODS",
  "ENERGY_AND_WATER", "FINANCE", "REAL_ESTATE", "TREASURY_BILLS", "VIDEOGAMES", "ARGENTINA_ADR"
] as const;

const transactions = Schema.Struct({
  page: Schema.optionalKey(page),
  limit: Schema.optionalKey(Schema.Literals([10, 20, 50])),
  status: Schema.optionalKey(text),
  type: Schema.optionalKey(text),
  currency: Schema.optionalKey(Schema.Literals(transactionCurrencies)),
  from_date: Schema.optionalKey(date),
  to_date: Schema.optionalKey(date),
  from_amount: Schema.optionalKey(nonnegative),
  to_amount: Schema.optionalKey(nonnegative)
}).check(
  Schema.makeFilter(({ from_date, to_date }) =>
    from_date === undefined || to_date === undefined || from_date <= to_date,
  { message: "from_date must be on or before to_date" }),
  Schema.makeFilter(({ from_amount, to_amount }) =>
    from_amount === undefined || to_amount === undefined || from_amount <= to_amount,
  { message: "from_amount must be less than or equal to to_amount" })
);

const trade = Schema.Struct({
  symbol,
  direction,
  currency: Schema.Literal("USD"),
  order_type: orderType,
  amount: Schema.optionalKey(positive.annotate({ description: "Order amount in USD; excludes shares" })),
  shares: Schema.optionalKey(positive.annotate({ description: "Number of shares; excludes amount" })),
  stop_price: Schema.optionalKey(positive.annotate({ description: "Required for STOP and STOP_LIMIT only" })),
  limit_price: Schema.optionalKey(positive.annotate({ description: "Required for LIMIT and STOP_LIMIT only" })),
  time_in_force: Schema.optionalKey(Schema.Literals(["DAY", "GTC"]).annotate({ description: "Required for LIMIT" }))
}).check(
  Schema.makeFilter(({ amount, shares }) => (amount === undefined) !== (shares === undefined), {
    message: "Supply exactly one of amount and shares",
    toJsonSchema: () => ({ oneOf: [{ required: ["amount"] }, { required: ["shares"] }] })
  }),
  Schema.makeFilter(({ order_type, stop_price }) =>
    (order_type === "STOP" || order_type === "STOP_LIMIT") === (stop_price !== undefined), {
    message: "stop_price is required for STOP and STOP_LIMIT and only applies to those orders",
    toJsonSchema: () => ({
      if: { properties: { order_type: { enum: ["STOP", "STOP_LIMIT"] } } },
      then: { required: ["stop_price"] },
      else: { not: { required: ["stop_price"] } }
    })
  }),
  Schema.makeFilter(({ order_type, limit_price }) =>
    (order_type === "LIMIT" || order_type === "STOP_LIMIT") === (limit_price !== undefined), {
    message: "limit_price is required for LIMIT and STOP_LIMIT and only applies to those orders",
    toJsonSchema: () => ({
      if: { properties: { order_type: { enum: ["LIMIT", "STOP_LIMIT"] } } },
      then: { required: ["limit_price"] },
      else: { not: { required: ["limit_price"] } }
    })
  }),
  Schema.makeFilter(({ order_type, time_in_force }) => order_type !== "LIMIT" || time_in_force !== undefined, {
    message: "time_in_force is required for LIMIT orders",
    toJsonSchema: () => ({
      if: { properties: { order_type: { const: "LIMIT" } } },
      then: { required: ["time_in_force"] }
    })
  })
);

// Require enough of each documented response to acknowledge the requested write.
// Financial statuses are returned as Wallbit reports them, including pending states.
const tradeAmount = Schema.optionalKey(Schema.Finite);
const tradePrice = Schema.optionalKey(Schema.NullOr(Schema.Finite));
const currencyReceipt = Schema.optionalKey(Schema.Struct({ code }));
const isTradeReceipt = Schema.is(Schema.Struct({
  data: Schema.Struct({
    symbol, direction, order_type: orderType, status: text, amount: tradeAmount, shares: tradeAmount,
    stop_price: tradePrice, limit_price: tradePrice,
    time_in_force: Schema.optionalKey(Schema.NullOr(Schema.Literals(["DAY", "GTC"])))
  })
}));
const isTransferReceipt = Schema.is(Schema.Struct({
  uuid, status: text, source_currency: currencyReceipt, dest_currency: currencyReceipt,
  source_amount: Schema.optionalKey(Schema.Finite)
}));
const isCardReceipt = Schema.is(Schema.Struct({ data: Schema.Struct({ uuid, status: cardStatus }) }));
const isKeyRevocation = Schema.is(Schema.Struct({
  message: Schema.String.check(Schema.isPattern(/^API key revoked successfully\.?$/iu))
}));

function matchesReportedValue(expected: Value | undefined, reported: Value | null | undefined) {
  if (expected === undefined || reported === undefined || expected === reported) return true;
  if (typeof expected !== "number" || typeof reported !== "number") return false;
  // Allow round-off in the numeric representation, not rounding to a different order size.
  return Math.abs(expected - reported) <= Math.max(Math.abs(expected), Math.abs(reported)) * Number.EPSILON * 4;
}

export const operations: readonly Operation[] = [
  { command: "balance checking", method: "GET", path: "/balance/checking", title: "Get available checking balances",
    scope: "read", effect: "read", input: empty },
  { command: "balance stocks", method: "GET", path: "/balance/stocks", title: "Get investment cash and stock holdings",
    scope: "read", effect: "read", input: empty },
  { command: "transactions list", method: "GET", path: "/transactions", title: "List and filter account transactions",
    scope: "read", effect: "read", input: transactions, send: "query",
    pagination: { items: "/data/data", metadata: "/data" } },
  { command: "trades create", method: "POST", path: "/trades", title: "Submit a stock or ETF order",
    scope: "trade", effect: "trade", input: trade, send: "body",
    acknowledges: (result, input) => isTradeReceipt(result) &&
      result.data.symbol.toUpperCase() === String(input.symbol).toUpperCase() &&
      result.data.direction === input.direction && result.data.order_type === input.order_type &&
      matchesReportedValue(input.amount, result.data.amount) && matchesReportedValue(input.shares, result.data.shares) &&
      matchesReportedValue(input.stop_price, result.data.stop_price) &&
      matchesReportedValue(input.limit_price, result.data.limit_price) &&
      matchesReportedValue(input.time_in_force, result.data.time_in_force),
    notes: "Supply exactly one of amount (USD) and shares. Status REQUESTED is not a fill. STOP and STOP_LIMIT are listed by OpenAPI." },
  { command: "fees get", method: "POST", path: "/fees", title: "Get the account's fee configuration",
    scope: "read", effect: "read", input: Schema.Struct({ type: Schema.Literal("TRADE") }), send: "body",
    notes: "A read-only POST. An empty data array means no matching configuration." },
  { command: "account-details get", method: "GET", path: "/account-details", title: "Get bank account details",
    scope: "read", effect: "read", send: "query", input: Schema.Struct({
      country: Schema.optionalKey(Schema.Literals(["US", "EU"])),
      currency: Schema.optionalKey(Schema.Literals(["USD", "EUR"]))
    }), notes: "Use US/USD or EU/EUR as applicable. Wallbit defaults to US/USD." },
  { command: "wallets get", method: "GET", path: "/wallets", title: "Get crypto deposit addresses",
    scope: "read", effect: "read", send: "query", input: Schema.Struct({
      currency: Schema.optionalKey(Schema.Literals(["USDT", "USDC"])),
      network: Schema.optionalKey(Schema.Literals(["ethereum", "arbitrum", "solana", "polygon", "tron"]))
    }), notes: "OpenAPI lists USDT and USDC as filters. Omit filters to list all wallets Wallbit returns." },
  { command: "rates get", method: "GET", path: "/rates", title: "Get a stored exchange rate",
    scope: "read", effect: "read", send: "query",
    input: Schema.Struct({ source_currency: code, dest_currency: code }),
    notes: "A stored rate is informational. This command does not exchange funds." },
  { command: "assets get", method: "GET", path: "/assets/{symbol}", title: "Get asset details by ticker",
    scope: "read", effect: "read", input: Schema.Struct({ symbol }) },
  { command: "assets list", method: "GET", path: "/assets", title: "Browse and search tradable assets",
    scope: "read", effect: "read", send: "query", input: Schema.Struct({
      category: Schema.optionalKey(Schema.Literals(categories)),
      search: Schema.optionalKey(text.check(Schema.isMaxCodePoints(100))),
      page: Schema.optionalKey(page),
      limit: Schema.optionalKey(page.check(Schema.isLessThanOrEqualTo(50)))
    }), pagination: { items: "/data", metadata: "" } },
  { command: "operations internal", method: "POST", path: "/operations/internal",
    title: "Move funds between checking and investment", scope: "unspecified", effect: "move-funds", send: "body",
    input: Schema.Struct({
      currency: code,
      from: account,
      to: account,
      amount: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 999999 }))
    }).check(Schema.makeFilter(({ from, to }) => from !== to, { message: "from and to must differ" })),
    acknowledges: (result, input) => isTransferReceipt(result) &&
      matchesReportedValue(String(input.currency).toUpperCase(), result.source_currency?.code.toUpperCase()) &&
      matchesReportedValue(String(input.currency).toUpperCase(), result.dest_currency?.code.toUpperCase()) &&
      matchesReportedValue(input.amount, result.source_amount),
    notes: "Requires completed investment verification. Wallbit's reference does not identify a specific key scope." },
  { command: "cards list", method: "GET", path: "/cards", title: "List active or suspended cards",
    scope: "read", effect: "read", input: empty },
  { command: "cards update-status", method: "PATCH", path: "/cards/{cardUuid}/status",
    title: "Block (SUSPENDED) or unblock (ACTIVE) a card", scope: "trade", effect: "update-card",
    input: Schema.Struct({
      cardUuid: uuid,
      status: cardStatus
    }), send: "body",
    acknowledges: (result, input) => isCardReceipt(result) &&
      result.data.uuid.toLowerCase() === String(input.cardUuid).toLowerCase() && result.data.status === input.status },
  { command: "api-key revoke", method: "DELETE", path: "/api-key", title: "Permanently revoke the current key",
    scope: "any", effect: "revoke-key", input: empty, acknowledges: isKeyRevocation,
    notes: "Revokes the API key used to invoke this request. Create and verify a replacement first when rotating keys." }
];

export function describe(operation: Operation) {
  const { schema, definitions } = Schema.toJsonSchemaDocument(operation.input, { onExcessProperty: "error" });
  const properties = "properties" in schema ? schema.properties : undefined;
  return {
    command: operation.command,
    title: operation.title,
    method: operation.method,
    path: prefix + operation.path,
    scope: operation.scope,
    effect: operation.effect,
    requiresExecute: operation.effect !== "read",
    inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", ...schema, $defs: definitions },
    flags: Object.entries(properties ?? {}).map(([key, property]) => ({
      name: key.replaceAll("_", "-").replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`),
      key,
      type: typeof property === "object" &&
        ("type" in property && (property.type === "number" || property.type === "integer") ||
          "enum" in property && Array.isArray(property.enum) && property.enum.every((value: unknown) => typeof value === "number"))
        ? "number" as const : "string" as const
    })),
    ...(operation.notes === undefined ? {} : { notes: operation.notes }),
    ...(operation.pagination === undefined ? {} : { pagination: operation.pagination })
  };
}

export interface RequestPlan {
  readonly method: Method;
  readonly url: URL;
  readonly body?: Input;
  readonly acknowledges?: (result: unknown) => boolean;
}

export function plan(operation: Operation, input: Input): RequestPlan {
  const pathKeys = new Set<string>();
  const path = operation.path.replaceAll(/\{(\w+)\}/g, (_, key: string) => {
    pathKeys.add(key);
    const value = input[key];
    if (value === undefined) throw new Error("Invalid operation path configuration");
    return encodeURIComponent(String(value));
  });
  const url = new URL(prefix + path, origin);
  const fields = Object.entries(input).filter(([key]) => !pathKeys.has(key));
  if (operation.send === "query") {
    for (const [key, value] of fields) url.searchParams.set(key, String(value));
  }
  const { acknowledges } = operation;
  return {
    method: operation.method,
    url,
    ...(operation.send === "body" ? { body: Object.fromEntries(fields) } : {}),
    ...(acknowledges === undefined ? {} : {
      acknowledges: (result: unknown) => acknowledges(result, input)
    })
  };
}
