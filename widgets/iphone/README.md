# Wallbit Holdings for iPhone

See your Wallbit stocks and ETFs on your Home Screen. The widget shows tickers and the number of shares you hold, without counting uninvested USD as a position. Tap it for the full list.

## Install on your iPhone

1. Install [Scriptable](https://apps.apple.com/app/scriptable/id1405459188).
2. Download [Wallbit-Holdings.scriptable](https://github.com/cuevaio/wallbit-cli/releases/download/iphone-widget-v1/Wallbit-Holdings.scriptable). In **Files → Downloads**, long-press the file and choose **Share → Scriptable**.
3. Open **Wallbit Holdings** in Scriptable and run it once. Paste your read-only API key from **Wallbit → Settings → API Keys** into the masked prompt.
4. On the Home Screen, touch and hold an empty spot, then select **Edit → Add Widget → Scriptable**. Choose a size, add it, then long-press the widget and choose **Edit Widget → Script → Wallbit Holdings**. Leave **Parameter** empty.

If Scriptable isn't offered in the share sheet, copy the complete [script source](Wallbit%20Holdings.js) into a new Scriptable script and name it **Wallbit Holdings**.

## How it works

- The widget reads `GET https://api.wallbit.io/api/public/v1/balance/stocks` directly over HTTPS. No hosted proxy or CLI is required on the phone.
- The key and last successful snapshot are stored in Scriptable’s Keychain. The shared script contains neither.
- Small, medium, and large widgets show up to 3, 4, and 10 tickers. An overflow count indicates more holdings. The Lock Screen shows only a shortcut to the script.
- The widget requests a refresh every 30 minutes; iOS decides when it runs. If a refresh fails, it can show up to two days of last-known holdings with a **Cached** label. Tap the widget and choose **Refresh** to fetch immediately.
- **Change key** validates a replacement before saving it. **Disconnect** removes the local key and cached holdings without revoking the key in Wallbit.
