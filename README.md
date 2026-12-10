# Wallbit CLI

An unofficial, agent-first CLI for the [Wallbit public API](https://developer.wallbit.io/docs). It covers all 14 operations in Wallbit's [OpenAPI reference](https://developer.wallbit.io/docs/api-reference/openapi.json). Built with TypeScript and Effect.

## Install

Requires Node.js 24 or newer. Install the package from npm:

```sh
npm install -g wallbit-cli
wallbit --version
wallbit commands
```

### Install the agent skill

If you already have the CLI, install its bundled [Wallbit skill](skills/wallbit/SKILL.md) into `~/.agents/skills`. This works offline and preserves any existing copy:

```sh
wallbit skill install
```

If you start with [the Wallbit listing on Skills.sh](https://skills.sh/cuevaio/wallbit-cli/wallbit), install the skill into your preferred agent:

```sh
npx skills add cuevaio/wallbit-cli --skill wallbit
```

The skill tells your agent to install `wallbit-cli` from npm when you ask it to use Wallbit and the executable is missing.

### Update the CLI

```sh
wallbit update --check  # Check npm without installing anything
wallbit update          # Update the current global npm installation
```

After a live Wallbit invocation, global npm installs check for a newer stable release in the background, at most once every 24 hours. The next invocation uses the updated version. Set `WALLBIT_AUTO_UPDATE=0` to opt out, for example when pinning a version. Auto-update is also skipped in CI, source checkouts, `npx`, and non-global installs. Discovery, help, version output, and dry runs stay offline.

### Configure Wallbit access

Create a key in Wallbit under **Settings → API Keys**. Set `WALLBIT_API_KEY` through your shell or secret manager, or use `WALLBIT_API_KEY_FILE` to point to a private file containing only the key. `WALLBIT_API_KEY` takes precedence when both are set. The CLI does not store keys, load `.env` automatically, or follow redirects. It sends the key only to `https://api.wallbit.io`.

For read workflows, use a `read` key and set `WALLBIT_READ_ONLY=1` to block every live write locally, including self-revocation. Dry runs remain available.

```sh
WALLBIT_API_KEY_FILE="$HOME/.config/wallbit/read-key" WALLBIT_READ_ONLY=1 wallbit balance checking
```

## Discover and run

```sh
wallbit commands
wallbit describe transactions list
wallbit transactions list --page 1 --limit 20 --from-date 2026-01-01
wallbit assets list --category ETF --search 'S&P 500' --limit 10
wallbit rates get --source-currency ARS --dest-currency USD
wallbit fees get --type TRADE
printf '%s\n' '{"country":"EU","currency":"EUR"}' | wallbit account-details get --input -
```

`commands` and `describe` run offline. `commands` lists local tooling separately and reports whether the agent skill is installed. `describe` returns a JSON input schema, the mapping from long flags to JSON properties, the required Wallbit scope when documented, and the operation's side effect. For input, pass named flags, a JSON object via `--input`, or a JSON object piped into `--input -`. Use one form per invocation; use the enum values listed in `describe`.

| Command | Wallbit operation |
| --- | --- |
| `balance checking` | Available checking balances |
| `balance stocks` | Investment holdings and available USD |
| `transactions list` | Transaction history with filters and pagination |
| `assets list` | Asset search and pagination |
| `assets get` | Asset details by symbol |
| `account-details get` | US or EU deposit details |
| `wallets get` | Crypto deposit addresses |
| `rates get` | Stored exchange rate |
| `fees get` | Fee configuration for the current tier (read-only POST) |
| `cards list` | Active and suspended cards |
| `trades create` | Stock or ETF order |
| `operations internal` | Move funds between checking and investment |
| `cards update-status` | Block or unblock a card |
| `api-key revoke` | Permanently revoke the key used for the request |

API key creation happens in Wallbit. External transfers, conversions, crypto withdrawals, historical prices, and trade cancellation are outside the documented public API.

## Preview writes

Every write requires either `--dry-run` or `--execute`. A dry run validates local input and prints the exact HTTP method, URL and JSON body without a key or network access. It does not check buying power, eligibility, execution price, or provider acceptance.

```sh
wallbit trades create --symbol AAPL --direction BUY --currency USD \
  --order-type LIMIT --shares 1 --limit-price 150 --time-in-force DAY --dry-run

wallbit operations internal --currency USD --from DEFAULT --to INVESTMENT --amount 25 --dry-run
wallbit cards update-status --card-uuid 550e8400-e29b-41d4-a716-446655440000 --status SUSPENDED --dry-run
wallbit api-key revoke --dry-run
```

Once the exact operation is authorized, run it with `--execute` in place of `--dry-run`. `REQUESTED` is an order status, not confirmation of a fill. A revoke operation always targets the key loaded in the current process.

## Automation contract

- Success prints one JSON object to stdout with `ok: true` and `schemaVersion: 1`. Live calls put the Wallbit response under `result` and HTTP status, request ID, and available rate-limit hints under `meta`. `--help` and `--version` produce plain text.
- Failure prints one JSON object to stderr with `ok: false` and `error.code`, `error.message`, and optional `error.details`. stdout stays empty.
- Pagination is explicit: request one `--page` at a time. Asset rows are at `result.data`, and asset pagination fields are at `result.{current_page,pages,count}`. Transaction rows are at `result.data.data`, and transaction pagination fields are at `result.data.{current_page,pages,count}`.
- Each invocation sends at most one request with a 20-second deadline. For rate-limited reads, use `error.details.rateLimit.retryAfter` (seconds or HTTP date) or `reset` (Unix seconds), when provided.
- Live writes require an acknowledgment. The CLI checks trade terms and transfer amounts or currencies when Wallbit returns them. The transfer receipt has no source or destination account fields. If the acknowledgment is missing or unexpected, the CLI returns `OUTCOME_UNKNOWN`; check Wallbit state before sending another write. The public API does not document idempotency keys.

| Exit | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Unexpected CLI failure or skill installation error |
| `2` | Usage, validation, execution flag, or unsupported installation error |
| `3` | Missing key, authentication failure, insufficient permissions, or read-only mode |
| `4` | Rate limited |
| `5` | Other Wallbit HTTP error |
| `6` | Read transport, timeout, response format, or update error |
| `7` | Write outcome unknown |

## Development

```sh
npm ci
npm test
node dist/cli.js --help
```

Tests intercept the fetch transport to verify every operation's method, path, parameters, body, and authentication behavior without contacting Wallbit.
