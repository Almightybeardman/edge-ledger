# Edge Ledger: trading journal for Windows

Our own journal app, with chart screenshots on every trade, session prep and review, prop evaluations, a trading rules tracker, and a Risk Guard page that shows and controls the RiskGuard add-on running inside ATAS X.

## Run it
Download the latest **Edge-Ledger-Setup** file from the Releases page and run it. After that the app updates itself when it opens. The app is not code-signed, so the first time Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**.

Your data is stored on this PC only. Use **Settings → Export backup** regularly. The backup is one file and includes your screenshots.

To look around first, click **Explore with demo data** on the dashboard. **Settings → Delete all data** clears it.

## Pages
- **Dashboard:** net P&L, win rate, profit factor, expectancy, day win rate, average win and loss, payoff, max drawdown, day streak, exit quality, post-exit move, MAE, cumulative P&L, daily P&L, P&L histogram with median, skew and Sharpe, and a drawdown chart with longest recovery.
- **Trades:** the trade log, CSV import, and the capture inbox.
- **Performance:** calendar with Today, Month, Year and All views. Pick a day to see its KPIs, a written summary, highlights, what to review, and that day's trades.
- **Reports:** results by setup, instrument, weekday, hour, tag, market regime and side.
- **Sessions:** pre-session prep (bias, theme, context, key areas and zones, long and short scenarios, planned setups, chart analysis with images) and a self-review (accuracy, execution, bias outcome). The Overview tab compares days with and without prep.
- **Evaluations:** any number of prop accounts with static, intraday trailing or end-of-day trailing drawdown, a profit target, and an equity chart. Trades are matched by the Account field.
- **Trading rules:** a daily checklist, rules that are checked automatically from your trades, streaks, a monthly heat map, and follow rate against equity.
- **Risk Guard:** live status and settings of the RiskGuard add-on in ATAS X (Windows app only). Changes are requests: the add-on applies its own locks and can refuse. Below that, journal-only limits that flag sessions and trades inside the app.

## Chart screenshots
- **Hotkey:** Ctrl+Shift+S captures the chart from anywhere. It looks for a window whose title contains "ATAS" (change this in Settings) and captures only that window. If a trade is open the picture goes on that trade, otherwise it goes to the capture inbox on the Trades page.
- **Capture chart button:** captures and asks which trade or session prep to attach it to.
- **Automatic at entry, trim and exit:** choose any combination in Settings. These fire when the app receives a trade event (see below).
- **Discord:** paste a channel webhook link in Settings and turn on posting. Each capture is sent with the instrument, side, prices and result. Nothing is sent until you add a webhook.
- You can still paste with Ctrl+V or drag images in, and annotate any screenshot with arrows, levels, boxes and text.

## Live trade events
The app listens on this PC only, at `http://127.0.0.1:47321/event`, for messages like:

    {"type":"entry","instrument":"MNQZ6","side":"Long","qty":2,"price":21450,"account":"Eval 50K A"}

`type` is `entry`, `trim` or `exit`. An entry opens a trade, trims are recorded as partial exits, and the exit closes the trade at the average exit price. The **Simulate entry / trim / exit** buttons in Settings send the same events so you can try it without ATAS.

## Sync and the iPhone app
- Sync is optional and uses your own Supabase project. Run `supabase-setup.sql` once in the Supabase SQL Editor, then enter the Project URL and the publishable key under Settings, Sync between devices. Never use the secret key.
- Trades, screenshots, sessions, evaluations, rules and settings sync. Chart capture settings and the Discord link stay on the PC.
- The phone app is the same app as a web page (`app/`), published by `.github/workflows/pages.yml` once GitHub Pages is switched on (repository Settings, Pages, Source: GitHub Actions). On the iPhone open it in Safari, then Share, Add to Home Screen.

## Not done yet
- **The ATAS side.** The Edge Ledger Bridge add-on (sends entries, trims and exits, plus a centred chart picture) and the RiskGuard control link are built on the trading PC and are not in this repository. The app listens for them on 127.0.0.1 only.
- **Sync against a real Supabase project** has not been run yet; it is tested against a stand-in server and the setup script against plain Postgres.
- Shared reports and an AI coach are not included.

## Source
`app/` is the journal itself (also the iPhone web app). `desktop/` is the Windows shell (Electron). Changing the version in `desktop/package.json` on main builds the installer on GitHub Actions and publishes it as a release, which is where the app looks for updates.
