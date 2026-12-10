import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Config, Effect, Option, Predicate, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { CliError } from "./errors.js";
import type { RequestPlan } from "./operations.js";

const errorBody = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  retry_after: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)))
});
const jsonObject = Schema.Record(Schema.String, Schema.Unknown);
const maxKeyFileBytes = 4096;

const apiKey = Effect.gen(function*() {
  const direct = yield* Config.option(Config.Redacted("WALLBIT_API_KEY"));
  if (Option.isSome(direct)) return direct.value;
  const file = yield* Config.option(Config.String("WALLBIT_API_KEY_FILE"));
  if (Option.isNone(file)) return yield* new CliError({
    code: "MISSING_API_KEY",
    message: "Set WALLBIT_API_KEY or point WALLBIT_API_KEY_FILE at a file containing the key."
  });
  return yield* Effect.tryPromise({
    try: async signal => {
      const handle = await open(file.value, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > maxKeyFileBytes) throw new Error("Expected a small API key file");
        const content = Buffer.alloc(maxKeyFileBytes + 1);
        let length = 0;
        while (length < content.length) {
          signal.throwIfAborted();
          const { bytesRead } = await handle.read(content, length, content.length - length, length);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > maxKeyFileBytes) throw new Error("API key file is too large");
        return Redacted.make(content.toString("utf8", 0, length).trim());
      } finally {
        await handle.close();
      }
    },
    catch: () => new CliError({ code: "MISSING_API_KEY", message: "Could not read WALLBIT_API_KEY_FILE." })
  });
}).pipe(Effect.mapError(error => error instanceof CliError ? error : new CliError({
  code: "MISSING_API_KEY",
  message: "Invalid Wallbit API key configuration."
})));

function redactJson(value: unknown, redact: (value: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(item => redactJson(item, redact));
  if (Predicate.isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactJson(item, redact)]));
  }
  return value;
}

export const send = Effect.fn("wallbit.send")(function*(plan: RequestPlan) {
  const key = yield* apiKey;
  const secret = Redacted.value(key);
  if (!/^[\x21-\x7e]+$/.test(secret)) {
    return yield* new CliError({ code: "MISSING_API_KEY", message: "Configure a valid Wallbit API key." });
  }
  const redact = (value: string) => value.replaceAll(secret, "[redacted]");
  const scrub = (value: string | undefined) => value === undefined ? undefined : redact(value).slice(0, 500);
  const { acknowledges } = plan;
  const write = acknowledges !== undefined;
  const client = yield* HttpClient.HttpClient;
  let request = HttpClientRequest.make(plan.method)(plan.url, {
    acceptJson: true,
    headers: { "X-API-Key": secret }
  });
  if (plan.body !== undefined) request = HttpClientRequest.bodyJsonUnsafe(request, plan.body);

  const uncertain = (details?: unknown) => new CliError({
    code: "OUTCOME_UNKNOWN",
    message: "Wallbit may have applied this operation. Verify its state before attempting it again.",
    ...(details === undefined ? {} : { details })
  });
  return yield* Effect.gen(function*() {
    const response = yield* client.execute(request).pipe(
      Effect.mapError(() => write ? uncertain() : new CliError({
        code: "NETWORK_ERROR", message: "Could not reach Wallbit."
      }))
    );
    const status = response.status;
    const raw = status === 204 ? null : yield* response.json.pipe(Effect.orElseSucceed(() => undefined));
    const provider = Option.getOrUndefined(Schema.decodeUnknownOption(errorBody)(raw));
    const headers = response.headers;
    const retryAfter = scrub(headers["retry-after"]) ?? provider?.retry_after;
    const meta = {
      status,
      requestId: scrub(headers["x-request-id"]),
      rateLimit: {
        limit: scrub(headers["x-ratelimit-limit"]),
        remaining: scrub(headers["x-ratelimit-remaining"]),
        reset: scrub(headers["x-ratelimit-reset"]),
        retryAfter
      }
    };

    if (status < 200 || status >= 300) {
      const details = {
        ...meta,
        providerCode: scrub(provider?.code),
        providerMessage: scrub(provider?.message ?? provider?.error)
      };
      if (write && (status < 400 || status === 408 || status >= 500)) return yield* uncertain(details);
      switch (status) {
        case 401:
          return yield* new CliError({ code: "AUTHENTICATION_FAILED", message: "Wallbit rejected the API key.", details });
        case 403:
          return yield* new CliError({ code: "PERMISSION_DENIED", message: "Wallbit denied this operation for the current key.", details });
        case 429:
          return yield* new CliError({ code: "RATE_LIMITED", message: "Wallbit rate limit reached. Check retryAfter or reset before trying again.", details });
        default:
          return yield* new CliError({ code: "API_ERROR", message: `Wallbit returned HTTP ${status}.`, details });
      }
    }
    if (acknowledges !== undefined && (status !== 200 || !acknowledges(raw))) return yield* uncertain(meta);
    if (status === 204) return { result: null, meta };
    const decoded = yield* Schema.decodeUnknownEffect(jsonObject)(raw).pipe(
      Effect.mapError(() => write ? uncertain(meta) : new CliError({
        code: "INVALID_RESPONSE", message: "Wallbit did not return a JSON object.", details: meta
      }))
    );
    return { result: redactJson(decoded, redact), meta };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: "20 seconds",
      orElse: () => Effect.fail(write ? uncertain() : new CliError({
        code: "TIMEOUT", message: "Wallbit did not respond within 20 seconds."
      }))
    })
  );
});
