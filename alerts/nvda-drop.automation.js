// OpenCode automation action. `input` contains now (epoch ms), state, and args.
const chartUrl = "https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&interval=5m&includePrePost=false";
const timezone = "America/New_York";
const minute = 60_000;
const exchangeClock = new Intl.DateTimeFormat("en-US", {
  timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
const quoteClock = new Intl.DateTimeFormat("en-US", {
  timeZone: timezone, hour: "numeric", minute: "2-digit"
});

function exchangeTime(epochMs) {
  const parts = Object.fromEntries(exchangeClock.formatToParts(epochMs).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

async function checkNvda({ now, args, state }) {
  const { thresholdPercent = 3, topic } = args ?? {};
  if (!Number.isFinite(thresholdPercent) || thresholdPercent <= 0 || thresholdPercent >= 100) {
    throw new Error("thresholdPercent must be a number between 0 and 100.");
  }
  if (typeof topic !== "string" || !/^nvda-[a-f0-9]{32}$/.test(topic)) {
    throw new Error("Configure an ntfy topic named nvda- followed by 32 random hexadecimal characters.");
  }

  const today = exchangeTime(now);
  // Allow delayed closing prints, but also check the exchange's actual session below.
  if (today.weekday === "Sat" || today.weekday === "Sun" || today.minute < 570 || today.minute > 975 ||
      state?.lastAlertDay === today.day) return;

  const quoteResponse = await fetch(chartUrl, { headers: { Accept: "application/json" }, redirect: "error" });
  if (!quoteResponse.ok) throw new Error(`Yahoo Finance returned HTTP ${quoteResponse.status}.`);
  const chart = (await quoteResponse.json())?.chart;
  const meta = chart?.result?.[0]?.meta;
  const { start, end } = meta?.currentTradingPeriod?.regular ?? {};
  const { regularMarketTime, regularMarketPrice: quote, chartPreviousClose: previousClose } = meta ?? {};
  if (chart?.error || meta?.symbol !== "NVDA" || meta?.currency !== "USD" || meta?.range !== "1d" ||
      ![start, end, regularMarketTime].every(value => Number.isSafeInteger(value) && value > 0) ||
      end <= start || ![quote, previousClose].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error("Yahoo Finance did not return a usable NVDA regular-session quote and previous close.");
  }

  const quotedAt = regularMarketTime * 1000;
  if (exchangeTime(start * 1000).day !== today.day ||
      regularMarketTime < start || regularMarketTime > end ||
      now > end * 1000 + 15 * minute || quotedAt > now + minute ||
      now - quotedAt > 20 * minute) return;

  const drop = (previousClose - quote) / previousClose * 100;
  if (drop + 1e-9 < thresholdPercent) return;

  const message = `NVDA is down ${drop.toFixed(2)}% to $${quote.toFixed(2)} from the previous close of $${previousClose.toFixed(2)}. Quote: ${quoteClock.format(quotedAt)} ET (Yahoo Finance).`;
  const push = await fetch(`https://ntfy.sh/${topic}`, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      Title: "NVDA price drop",
      Click: "https://finance.yahoo.com/quote/NVDA/"
    },
    body: message
  });
  if (!push.ok) throw new Error(`ntfy did not accept the NVDA alert (HTTP ${push.status}).`);
  return { state: { lastAlertDay: today.day } };
}

return await checkNvda(input);
