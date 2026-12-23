<p align="center"><img src="docs/wow-forever-logo.png" alt="World of Warcraft: Forever logo" width="280"></p>

# WoWF Auctioneer

A web page you run on your own computer that watches the World of Warcraft: Forever auction houses, shows what is worth
buying and reselling, and keeps track of your own trades. It needs [Node.js](https://nodejs.org) and nothing else, and
your data stays on your computer.

**[What it does](#what-it-does)** ·
**[Install it](#install-it)** ·
**[Blizzard developer account](#blizzard-developer-account)** ·
**[In-game addon](#in-game-addon)** ·
**[Keep it running](#keep-it-running)** ·
**[Phone and other devices](#use-it-from-your-phone-or-another-computer)** ·
**[Updating](#updating)** ·
**[Troubleshooting](#troubleshooting)**

## What it does

The trades and the character in these pictures are made up. The prices are real:
[Data by Umbral Market](https://umbralmarket.com/forever).

### Watch items on two auction houses

See the lowest price on both houses, the profit after the auction house cut, sales per day and whether you have been
undercut. Open an item for its price history, order book and your own position.

![Watched items, with one item opened to show its price chart and order book](docs/screenshots/watched-items.png)

### Find what to flip

The scanner compares every item on both houses and ranks the ones that stay profitable, not only the ones that look
good right now. It also covers Barrens Merchant's Favor crates, Craftsman's Writs, tailoring crafts, and items cheap
enough to buy out and relist.

![The scanner, with items ranked by how reliably they can be flipped](docs/screenshots/scanner.png)

### Know when to buy and sell

Finds the cheapest and dearest weekdays and hours, for the whole market and for each item you watch.

![Best time to buy and sell, with charts by hour and weekday](docs/screenshots/timing.png)

### Track your trades

Shows what you have earned, what is still on sale, the deposits you could lose, and which auctions are worth
relisting. Type trades in by hand, or let the [addon](#in-game-addon) write them down for you.

![Trade totals and the list of things that need attention](docs/screenshots/trades.png)

### See what your unsold items are worth

With the addon, the page also shows what is in your bags, bank and mailbox, what you paid and what it would sell for.

![Inventory with its value and profit](docs/screenshots/inventory.png)

## Install it

### What you need

| | |
|---|---|
| Computer | Windows, macOS or Linux. A small always-on machine is ideal, because prices are only collected while the app runs. |
| Software | [Node.js](https://nodejs.org) **22.13 or newer** (the LTS version is fine). Check yours with `node --version`. |
| Memory and disk | About 200 MB of memory. Plan for 1 GB of disk; history is kept for 45 days. |
| Internet | Access to umbralmarket.com, and to battle.net and blizzard.com for the Blizzard feed. |
| Game region | EU or US, any realm type. |
| Recommended | A free [Blizzard developer client](#blizzard-developer-account), for the order book and sales per day. |
| Optional | The [in-game addon](#in-game-addon), to log trades without typing. |

### 1. Get the files

With Git:

```
git clone https://github.com/IgnPilv/wowf-auctioneer.git wow-auctioneer
cd wow-auctioneer
```

Without Git: on the repository page choose **Code**, then **Download ZIP**, and unzip it into a folder of your own.

### 2. Start it

In a terminal in that folder:

```
node server.js
```

Open http://localhost:8787 in a browser. Closing the terminal stops the app; see [Keep it running](#keep-it-running).
A warning that "SQLite is an experimental feature" is normal.

The first start creates `config.json` (your settings) and the `data` folder (price history, trade log, credentials).

### 3. Choose your realm

At the top of the page set **Region**, **Realm type**, **Buy on** and **Sell on**. They are saved at once. A new copy
starts on EU, PvE, buying on Horde and selling on neutral.

**Cut on sell house** is what the auction house keeps from a sale. The app assumes 15% on neutral and 5% on a faction
house. Compare it with a real sale in game and correct it if it differs.

### 4. Add items to watch

A new copy watches one example item. Type a name in **Check any item** and pick a result to look it up and watch it.

Next, set up the [Blizzard developer account](#blizzard-developer-account) and the [addon](#in-game-addon).

## Blizzard developer account

### Why it is needed

Prices come from Umbral Market and work without any account. Umbral Market does not give the app every single auction,
though. Those come straight from Blizzard, and Blizzard only answers programs that identify themselves with a client
ID and secret. Getting one is free. Everyone who runs the app needs their own.

### What does not work without it

| | Without | With |
|---|---|---|
| Lowest prices, price history, best times | Yes | Yes |
| Scanner, crate and writ lists, tailoring | Yes, with region-wide sales only | Yes, with sales for each auction house |
| Trade log and addon | Yes | Yes |
| Vendor prices and deposits for your trades | Yes | Yes |
| Vendor price and deposit columns in the scanner | Mostly empty | Yes |
| Sales per day for each auction house | **No** | Yes |
| Full order book and its history | **No** | Yes |
| Buy out and relist | **No** | Yes |
| Noticing that one of your auctions is gone from the auction house | **No** | Yes |
| Item icons | **No** | Yes |

You can start without it and add it later.

### How to get it

1. Go to the [Battle.net developer portal](https://community.developer.battle.net) and log in with your normal
   Battle.net account. Accept the API terms if it asks, and add an authenticator if Blizzard wants one.
2. Open [**API Access**](https://community.developer.battle.net/access/clients) and choose **Create Client**.
3. Fill in the form:
   - **Client Name:** anything that nobody else has used, so add some random letters or numbers.
   - **Redirect URLs:** leave empty. If it insists, enter `http://localhost`.
   - **Service URL:** tick "I do not have a service URL for this client".
   - **Intended Use:** for example "Personal tool that reads auction house data".
4. Save it, then copy the **Client ID** and the **Client Secret**. Keep the secret somewhere safe, as it may not be
   shown again.
5. On the app's page open **Blizzard feed: full order book**, paste both and press **Save and test**. Every step
   should say "ok". If the sign-in fails, wait 15 minutes: a new client can take that long to work.

Blizzard changes its website now and then, so names there may differ slightly.

The ID and secret are saved only in `data/blizzard.json` on your computer and sent only to Blizzard. Treat the secret
like a password and do not share it.

Sales per day need two scans about an hour apart before the first numbers appear, and about a day to settle.

## In-game addon

"WoWF Auction Log" writes down what you buy, list, cancel, sell and collect on every character, and counts the items
you hold that can be traded. It only listens. It does not buy, post or handle mail for you, and it sends nothing
anywhere: you copy its text and paste it into the page yourself.

### Install the addon

1. Copy the folder `addon/WoWFItemChecker` into the game's AddOns folder, normally
   `C:\Program Files (x86)\World of Warcraft\_forever_\Interface\AddOns`. This is on the computer you play on, which
   does not have to be the one that runs the app.
2. Restart the game. Check that **WoWF Auction Log** is ticked under **AddOns** on the character screen.

### Use it

1. Trade as usual. Purchases, listings and cancellations are logged when you make them. A sale or an expired auction is
   logged when you **collect its mail**.
2. Open the mailbox or auction house and press **Copy log** beside it, or type `/wfc` anywhere.
3. Press **Ctrl+C** in the window that opens.
4. On the app's page click an empty spot and press **Ctrl+V**. The page shows what it added.

To have your bank counted, open it once in game. Pasting the same log twice is safe, and the latest paste can be undone.

| Command | What it does |
|---|---|
| `/wfc` | Opens the log to copy |
| `/wfc all` | Copies everything recorded, not only what is new |
| `/wfc info` | Shows how much is recorded and the last error, if any |

The addon starts recording when you install it. Add older trades by hand under **My trades**.

## Keep it running

**Windows:** open Task Scheduler and choose **Create Basic Task**. Trigger: "When I log on". Action: "Start a program",
with program `node`, arguments `server.js`, and "Start in" set to the app's folder. In the task's properties, untick
"Stop the task if it runs longer than 3 days".

**Linux** with systemd, with the app in `~/wow-auctioneer`:

```
mkdir -p ~/.config/systemd/user
cp wow-auctioneer.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now wow-auctioneer
loginctl enable-linger
```

The last line keeps it running when you are logged out. See its messages with
`journalctl --user -u wow-auctioneer -f`.

**macOS:** leave the terminal window open, or add `node server.js` to a login item of your own.

## Use it from your phone or another computer

By default only the computer it runs on can open the page. **The page has no login:** anyone who can open it can read
your trade log and change it. Never forward its port to the internet.

Stop the app before editing `config.json`, because the app rewrites that file.

- **With [Tailscale](https://tailscale.com) (safest):** install it on both devices, then add `"tailscale": true` to
  `config.json`. Open `http://<the computer's Tailscale address>:8787`.
- **On your home network:** add `"host": "0.0.0.0"` to `config.json`, allow Node through the firewall if asked, and
  open `http://<the computer's address>:8787`. Everyone on that network can then open it.

If you use a domain name of your own, also add it: `"allowedHosts": ["auction.example.com"]`. Put a login in front of
it, for example in your reverse proxy.

## Settings in config.json

Most settings are changed on the page. These are only in the file:

| Setting | Meaning | Default |
|---|---|---|
| `port` | Port of the page. `node server.js --port 9000` also works. | `8787` |
| `host` | Address to answer on. `0.0.0.0` means every network this computer is on. | `127.0.0.1` |
| `tailscale` | Also answer on this computer's Tailscale address. | off |
| `allowedHosts` | Your own domain names for the page. | none |
| `pollMinutes` | Minutes between checks. New prices come about once an hour, so lower values gain nothing. | `15` |

## Updating

Stop the app, then:

- **With Git:** run `git pull` in the app's folder.
- **Without Git:** download the ZIP again and copy its files over the old ones.

Start the app again and reload the page. Your `config.json` and `data` are not touched. If the addon changed, copy its
folder into AddOns again; the game keeps your log.

## Backing up and moving

Everything of yours is in `config.json` and the `data` folder. Stop the app and copy both. To move to another
computer, install the app there and put both in its folder before starting it. Run only one copy at a time, or your
trade logs drift apart.

Do not share these two: they hold your trades and your Blizzard secret. Git ignores them.

## Good to know

- **Prices are hourly.** Blizzard publishes each auction house about once an hour, and "Rescan" cannot get newer ones.
- **A high asking price is not a sale.** Trust sold per day over profit, and try a few items before buying many.
- **Sales are estimates.** Blizzard publishes no sale records. The app counts auctions that disappear well before they
  could have expired.
- **The item lists come from player guides** and may contain mistakes. To change them, edit `make-lists.js` and run
  `node make-lists.js`.

## Troubleshooting

| Problem | What to do |
|---|---|
| "node is not recognized" or "command not found" | Install Node, then open a new terminal. |
| An error that mentions `node:sqlite` | Node is older than 22.13. Update it. |
| The page does not open | Check that the terminal still shows the `http://localhost:8787` line. If the port is taken, start with `--port 9000`. |
| "is not in allowedHosts" | You opened the page under a name the app does not know. Use its IP address, or see [other devices](#use-it-from-your-phone-or-another-computer). |
| Blizzard shows an error when you create the client | The name is probably taken. Try a more unusual one. |
| The Blizzard test fails at "sign in" | The client is new (wait 15 minutes), or the ID or secret was copied wrong. Paste both again. |
| Sold per day is empty | The Blizzard feed is not set up, or it has not seen two scans yet. |
| Settings you typed into `config.json` disappear | Stop the app before editing the file. A missing comma also makes the app start with default settings. |
| The addon is not listed in game | The path must end in `AddOns/WoWFItemChecker/WoWFItemChecker.toc`, without an extra folder in between. |
| A sale is missing after pasting | Collect its mail in game, then copy and paste again. |

## Files

| File | What it is |
|---|---|
| `server.js`, `index.html` | The app |
| `lists.json`, `make-lists.js`, `writ-turnins.json` | The item lists and the script that builds them |
| `addon/WoWFItemChecker` | The in-game addon, "WoWF Auction Log" |
| `docs` | The pictures on this page |
| `wow-auctioneer.service` | Runs the app in the background on Linux |

## Credits and terms

- Prices, history and recipes: [Umbral Market](https://umbralmarket.com/forever). Their
  [rules](https://umbralmarket.com/forever/developers) ask for a visible "Data by Umbral Market" link, which is at the
  bottom of the app's page. Keep it there, and do not resell the data.
- Order book: Blizzard's Battle.net API, with your own developer client and under Blizzard's terms.
- Writ list and hand-in places: [WoW Forever Market Tools](https://aidvir.github.io/wow-forever-favor/) by aidvir.
  Crate list: guides on wow-professions.com and method.gg.
- This is a non-commercial fan project. It is not affiliated with or endorsed by Blizzard Entertainment.
- World of Warcraft® and Blizzard Entertainment® are trademarks or registered trademarks of Blizzard Entertainment,
  Inc., in the U.S. and/or other countries. The World of Warcraft: Forever logo, the item icons in the pictures and
  other game content belong to Blizzard and are not covered by any license given for this project.
