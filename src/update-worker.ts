import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { update } from "./update.js";

await Effect.runPromiseExit(update("auto").pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" }),
  Effect.withTracerEnabled(false)
));
