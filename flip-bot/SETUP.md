# Flip Bot: phone setup

Posts to Discord when it finds something you could resell for £25+ profit. It never buys anything.

- 🔵 **Shop deal to check:** a cheap branded pair in a sale. The message says what it must sell for.
- 🟢 **Worth buying:** the sums work, using sold prices you've entered. Pings everyone.
- 🟡 **Read the description:** the price works, but the seller doesn't clearly say it's in good condition.
- 🟠 **Suspiciously cheap:** could be fake or faulty.
- 🔨 **Auction ending:** the bidding is still well under your limit. Tells you the most to bid.
- 🤝 **Worth making an offer:** one list at about 6pm of pairs that haven't sold and are just over your limit.

Everything except 🔵 and 🟢 shop deals needs the eBay keys in part 4.

## 1. Discord

1. Make a channel, e.g. `#flips`.
2. Channel settings > Integrations > Webhooks > New Webhook > **Copy Webhook URL**.

## 2. Cloudflare (free)

1. Sign up at cloudflare.com and open **Workers & Pages**.
2. **Create application**, then **Get started** next to **Import a repository**.
3. Connect GitHub and choose **signal-bot**.
4. Set the project name to `flip-bot`. It must match exactly.
5. Set the root directory to `flip-bot`, then **Save and Deploy**.
6. Open the bot, then **Settings > Variables and Secrets**, and add:

| Name | Type | Value |
|---|---|---|
| `DISCORD_WEBHOOK` | Secret | the link from step 1 |

Within a couple of minutes, Discord should say **Flip Bot is on**. Shop deals now work.

## 3. Your sold prices

Look up each model in the eBay app with the **Sold items** filter on. Use a middle price, then add these as **Text**:

| Name | Example |
|---|---|
| `PRICES` (used pairs) | `xt6 95, nb990v6 100, nb992 110, kayano14 85` |
| `PRICES_NEW` (brand new pairs) | `xt6 140, kayano14 110` |
| `PRICES_DATE` | `2026-12-28` |

The numbers above are only examples. After 30 days the bot stops using them until you re-check.

Fewer models means faster alerts. With four, each is checked about every 80 seconds. With all of them, it's about every 3 minutes.

Model names: `xt6` `nb990v2` `nb990v3` `nb990v4` `nb990v5` `nb990v6` `nb991` `nb992` `nb993` `kayano14` `detroit` `sisweat`

## 4. eBay search (optional)

1. Sign up at developer.ebay.com and create a **Production** keyset.
2. Add these in Cloudflare as **Secrets**: `EBAY_APP_ID` (App ID) and `EBAY_CERT_ID` (Cert ID).

**Never put keys or the webhook link in this repository. It's public.**
