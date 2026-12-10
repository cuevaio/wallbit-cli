# NVDA price-drop notifications

`nvda-drop.automation.js` is an OpenCode Code Mode automation action. It sends an [ntfy](https://docs.ntfy.sh/subscribe/phone/) push when NVIDIA (NVDA) is at least **3% below the previous regular-session close**. It sends at most one alert per US trading session after a successful delivery.

## Run it

- Use a cron trigger of `*/5 9-16 * * 1-5`, timezone `America/New_York`.
- Use this script as the Code Mode action; set the action args to `{ "thresholdPercent": 3, "topic": "<your topic>" }`. The topic must be `nvda-` followed by 32 random hex characters. Keep this topic out of public code and logs; anyone with the topic can read and post messages.
- On your phone, install [ntfy](https://apps.apple.com/app/ntfy/id1625396347), subscribe to the topic on `ntfy.sh`, and allow notifications.
- To verify the rules with synthetic quotes and a mock delivery, run `node --test test/nvda-alert.test.mjs`.

The script checks the quote’s regular-session window and timestamp before using it. It skips weekends, holidays, premarket and after-hours prices, and quotes more than 20 minutes old. It checks for delayed closing quotes for up to 15 minutes after the session. The notification includes the quote time. Yahoo Finance quotes can be delayed or unavailable. The alert uses only public market prices and does not require your Wallbit key.
