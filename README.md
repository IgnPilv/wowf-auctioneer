# WoWF Auctioneer

A web page you run on your own computer that watches the World of Warcraft: Forever auction houses, shows what is worth
buying and reselling, and keeps track of your own trades. Play on the same computer, and it reads your trades from the
game's addon by itself. Horde and Alliance, PvE and PvP each get their own profile. It needs [Node.js](https://nodejs.org) and nothing else, and
your data stays on your computer.

**[What it does](#what-it-does)** ·
**[Install it](#install-it)** ·
**[Blizzard developer account](#blizzard-developer-account)** ·
**[In-game addon](#in-game-addon)** ·
**[How data gets in](#how-data-gets-from-the-game-to-the-page)** ·
**[Keep it running](#keep-it-running)** ·
**[Phone and other devices](#use-it-from-your-phone-or-another-computer)** ·
**[Updating](#updating)** ·
**[Troubleshooting](#troubleshooting)**

## What it does

The trades and the character in these pictures are made up. The prices are real:
[Data by Umbral Market](https://umbralmarket.com/forever).

### Everything on one screen

![The main page: profit and gold on the left, items with their signals in the middle, the open item on the right](docs/screenshots/workstation.png)

On the left is today's profit with a bar for each day, your gold, and below it what happened lately. Click a bar or a figure
to see what makes it up. In the middle are the lists: **My items**, **Market**, **New lows** and **Buy out and relist**.
On the right is the item you picked.

**My items** shows a signal for each item:

| Signal | Meaning |
|---|---|
| **Collect** | An auction ran out. Collect the mail. |
| **Reprice** | You were undercut, and relisting still pays. |
| **List** | It is in your bags and can go on sale. |
| **Buy** | It leaves enough profit after the auction house cut, and it has been selling lately. |
| **Stop** | Buy no more of it for now. |
| **Hold** | Nothing to do. |

**Positions** shows what you have on auction or in your bags, and **All** adds the items you only watch.

Pick an item to see its price chart, fees, order book and your own trades with it. The button with the other faction's name
adds that auction house's price to the chart and the lists. Signals are advice worked out from past prices, not a promise: check the price in game before you buy.

Every list can be filtered by **tag**, such as Winner, Fast or Stop buying, and by the game's own **item category**, such as
Armor › Leather. Tick as many of each as you like: a list then shows the items that have any of the ticked tags and any of
the ticked categories. Both work together with the search box and stay on when you open another tab, until you press **Clear**.
You give an item its tag yourself, after picking it. The categories come from Blizzard's item data, so they need the free
[Blizzard developer account](#blizzard-developer-account), and the first time they take a few minutes to appear.

![The market list with three categories ticked](docs/screenshots/filters.png)

The circles at the top show how old the prices of each auction house are: green under 15 minutes, amber up to 75,
red after that. Click them for details.

### Best hours to buy and sell

**Best hours**, a button above **My items**, shows for each item when it is usually cheapest and dearest. It is worked out
again after every hourly scan and needs at least four full days of prices. Each item is tested against chance, so it tells
you when no hour really stands out. **Hour and weekday** shows when the whole market spends the most.

![Best hours for each item, with charts by hour](docs/screenshots/best-hours.png)

### Search the whole auction house

**Market** compares every item on both houses and ranks the ones that stay profitable, not only the ones that look good
right now. It takes off the deposits you would lose on failed auctions, and marks down items that never sell.
**New lows** lists items at their lowest price in a week, or in as many days as you choose.
**Buy out and relist** finds items cheap enough to buy up completely. Search for any other item there to see why it does not
qualify.

![The market list, ranked by how reliably items can be flipped](docs/screenshots/market.png)

### Find new items and plan your buys

**More**, then **More like your picks**, looks for items that resemble the ones you made a profit with. It compares what
Blizzard's item data says about them, how much they are wanted, and what they really sold for after the cut and lost
deposits. It needs some finished trades to learn from, and the free [Blizzard developer account](#blizzard-developer-account).
It finds more of what already works for you, not new kinds of trade.

![Items that resemble your profitable ones, and how your tests go](docs/screenshots/picks.png)

- **Test** puts an item on your watchlist and gives it a **Buy** signal for up to 2, with a highest price to pay.
- Two profitable sales settle a test. 36 hours on sale without one, or a loss, drops the item. Your trade log decides.
- **Not for me** hides an item. After two of the same series, the rest of that series is hidden too.

How many to buy fits in the gold you have, and in a limit per item: 15% of what you are worth, until you save your own
under **More**, then **Settings**.

**More**, then **Craft cost**, works out what any recipe costs to make at the prices on auction now, and what the result
sells for. It knows all professions, and takes a list of materials of your own too.

![Craft cost: the materials, what they cost and what the result sells for](docs/screenshots/craft.png)

Item names have a **Wowhead** link, so you can look an item up before you buy it.

### Follow your gold

See what your trading gold has grown to, how much is free to invest, what is on sale and what is still on its way. Click a
figure for the details, day by day. Note gold you put in or take out, so it never looks like profit or loss.

![Your gold: what it is worth, where it is and each day's result](docs/screenshots/gold.png)

After every export the page checks its books: does every item have a buy price, does every line of the log belong to a
trade, and does your gold fit your trades. It tells you what does not add up. Between exports it estimates from the hourly
prices which of your auctions have **likely sold** since the last scan. That stays an estimate until you collect the mail.
The window of a day's profit also shows what is still to come from auctions that sold but are not paid out yet.

The **More** menu also has what is in your bags, and downloads of your trades and gold for a spreadsheet.

![Profit by item](docs/screenshots/profit.png)

### One page for all your characters

Each profile has its own realm type, faction, watchlist and trades. Switch between them at the top, or choose
**All profiles** to see them side by side.

![All profiles side by side, with the profit of each](docs/screenshots/profiles.png)

### On your phone

On a phone the page has its own layout: your profit and gold first, then the lists, and each item on its own screen. See
[how to open it there](#use-it-from-your-phone-or-another-computer).

<img src="docs/screenshots/phone.png" alt="Home on a phone: profit by day and your gold" width="260"> <img src="docs/screenshots/phone-list.png" alt="Your items on a phone" width="260"> <img src="docs/screenshots/phone-item.png" alt="One item on a phone" width="260">

The earlier version of the page is still there under **Old page**, at `/old`.

## Install it

### What you need

| | |
|---|---|
| Computer | Windows, macOS or Linux. A small always-on machine is ideal, because prices are only collected while the app runs. |
| Software | [Node.js](https://nodejs.org) **22.13 or newer** (the LTS version is fine). Check yours with `node --version`. |
| Memory and disk | About 700 MB of memory with all four profiles, less if you turn some off. Plan for 2 GB of disk; hourly prices are kept for 14 days, and a short summary of each day for good. |
| Internet | Access to umbralmarket.com, and to battle.net and blizzard.com for the Blizzard feed. |
| Game region | EU or US, any realm type. |
| Recommended | A free [Blizzard developer client](#blizzard-developer-account), for the order book and sales per day. |
| Optional | The [in-game addon](#in-game-addon), to log trades without typing. Run the app on the computer you play on, and it reads them by itself. |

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
node gateway.js
```

Open http://localhost:8787 in a browser. Closing the terminal stops the app; see [Keep it running](#keep-it-running).
A warning that "SQLite is an experimental feature" is normal.

The first start creates `config.json` (settings for the whole app) and the `profiles` folder (watchlists, price history,
trade logs, credentials).

### 3. Choose your realm

A new copy is set up for Europe, with four profiles: PvE Horde, PvE Alliance, PvP Horde and PvP Alliance. If that is not
right for you, stop the app, change these lines in `config.json` and start it again:

- **You play in the US:** `"region": "us"`
- **You play on a roleplay realm:** `"roleplay": true`
- **You do not need all four:** list only yours, for example `"profiles": ["pve"]`. The names are `pve` (PvE Horde),
  `ally` (PvE Alliance), `pvp` (PvP Horde) and `pvpa` (PvP Alliance).

The app assumes that the auction house keeps 15% of a sale on neutral and 5% on a faction house. Compare it with a real
sale in game. If it differs, stop the app and change `cuts` in `profiles/<name>/config.json`.

### 4. Add items to watch

Each profile starts with one example item. Type a name in **Find any item**, pick a result and press **Watch**.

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
| Market list and tailoring | Yes, with region-wide sales only | Yes, with sales for each auction house |
| Trade log and addon | Yes | Yes |
| Vendor prices and deposits for your trades | Yes | Yes |
| Vendor price and deposit columns in the market list | Mostly empty | Yes |
| Sales per day for each auction house | **No** | Yes |
| Full order book and its history | **No** | Yes |
| Buy out and relist | **No** | Yes |
| More like your picks | **No** | Yes |
| Noticing that one of your auctions is gone from the auction house | **No** | Yes |
| Filter by item category | **No** | Yes |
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
5. On the app's page open **More**, then **Settings**. Paste both below **Blizzard price data** and
   press **Save and test**. It should say "all fine". If the sign-in fails, wait 15 minutes: a new client can take that long to work.

Blizzard changes its website now and then, so names there may differ slightly.

You do this once for all profiles. The ID and secret are saved only on your computer, in the `profiles` folder, and sent
only to Blizzard. Treat the secret
like a password and do not share it.

Sales per day need two scans about an hour apart before the first numbers appear, and about a day to settle.

## In-game addon

"WoWF Auction Log" writes down what you buy, list, cancel, sell and collect on every character, and counts the items you
hold that can be traded and your gold. At the auction house it can also look up the current prices of the items you watch.
It does not buy, post or handle mail for you.

### How data gets from the game to the page

**If the app runs on the computer you play on**, press **Export to file** in game, then **Enter**. That is all. The game
reloads and saves the addon's file, and the app reads it a few seconds later. Nothing to copy, and no extra program.

**If the app runs on another computer**, or you prefer it: press **Export to clipboard**, copy the text and paste it into
the page. This always works, also next to the other way.

What happens and what does not:

- No addon can reach the internet or the page. The addon only notes things down, and the game writes that to a file when it
  reloads, when you log out or when you quit.
- The app looks for one file, `WoWFItemChecker.lua` in the game's `SavedVariables` folder. It only reads it. It does not
  read other game files, your screen or the running game, it changes nothing there, and it sends your trades nowhere. To
  find the game it asks Windows where it is installed, or looks in the usual folders.
- The other way round is by hand. The addon knows which items you watch only after you
  [paste that list](#scan-prices-in-game) into it.
- Market prices come from the internet about once an hour and have nothing to do with the addon.

> **Blizzard's rules:** they do not clearly say whether a program may read the files the game saves. Whether you use it is
> your decision. To turn it off, put `"gameFolder": false` in [config.json](#settings-in-configjson) and paste instead.

### Install the addon

1. Copy the folder `addon/WoWFItemChecker` into the game's AddOns folder, normally
   `C:\Program Files (x86)\World of Warcraft\_forever_\Interface\AddOns`. This is on the computer you play on, which
   does not have to be the one that runs the app.
2. Restart the game. Check that **WoWF Auction Log** is ticked under **AddOns** on the character screen.

### Export your trades

1. Trade as usual. Purchases, listings and cancellations are logged when you make them. A sale or an expired auction is
   logged when you **collect its mail**.
2. Open the auction house or mailbox. The buttons are beside it.
3. Then one of these:
   - **Export to file:** it puts `/reload` in the chat box. Press **Enter**. With the page open you see "Export read from
     the game". Logging out saves the file too.
   - **Export to clipboard:** press **Ctrl+C** in the window that opens, then **Ctrl+V** on the app's page.

Either way it carries everything: new trades, what your characters hold, their auctions, their gold, and the prices you
scanned.

The first time a character turns up, the page asks which profile it belongs to. With only one profile it does not need to
ask. After that its trades go to that profile by themselves, whichever one you have open. Change it under
**All profiles**. The log does not name the realm, so two characters with the same name end up in one profile.

Export at the auction house to also see what has sold but not been paid out yet, and to have the page compare its list of
auctions with the game's. The game only shows this for the auction house you are at.

To have your bank counted, open it once in game. Exporting twice is safe, nothing is added twice.
To choose whose gold counts as trading gold, open **More**, then **Free gold**.

### If the app does not find the game

The app looks for the game by itself, in the usual places on Windows, macOS and Linux. **More**, then
**Paste from the addon**, shows whether it found it. If not, stop the app, add the game's folder to `config.json` and start
it again. On Windows write every backslash twice, or use `/`:

```
"gameFolder": "D:/Games/World of Warcraft"
```

### Scan prices in game

The page gets new prices about once an hour. **Scan prices** at the auction house reads them in game right now, for the
items you watch and those you have on auction.

1. Once: on the page open **More**, then **Paste from the addon**, and press **Copy watched list**. In game type
   `/wfc list` and press **Ctrl+V**. The addon remembers it. Do this again when you watch new items.
2. Press **Scan prices**. Keep the auction house open and do not search until it is done. It scans the auction house you are
   at, so go to the other one for its prices.
3. Copy the prices and paste them into the page, or press **Export to file**, which takes them along. An export never scans
   by itself.
4. The page uses these prices until the next hourly scan of that auction house.

### Commands

| Command | What it does |
|---|---|
| `/wfc` | The same as **Export to clipboard**: everything new in one text |
| `/wfc all` | The same with everything recorded, not only what is new |
| `/wfc log` | Only the log, without prices |
| `/wfc scan` | The same as **Scan prices**, at the auction house |
| `/wfc list` | Opens the box for the watched list |
| `/wfc export` | Export to file: reloads the game at once |
| `/wfc info` | Shows how much is recorded and the last error, if any |

The addon starts recording when you install it. Add older trades by hand with **Add trade**.

## Keep it running

**Windows:** open Task Scheduler and choose **Create Basic Task**. Trigger: "When I log on". Action: "Start a program",
with program `node`, arguments `gateway.js`, and "Start in" set to the app's folder. In the task's properties, untick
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

**macOS:** leave the terminal window open, or add `node gateway.js` to a login item of your own.

## Use it from your phone or another computer

By default only the computer it runs on can open the page. **The page has no login:** anyone who can open it can read
your trade log and change it. Never forward its port to the internet.

Stop the app before editing `config.json`, and start it again afterwards.

- **With [Tailscale](https://tailscale.com) (safest):** install it on both devices, then add `"tailscale": true` to
  `config.json`. Open `http://<the computer's Tailscale address>:8787`.
- **On your home network:** add `"host": "0.0.0.0"` to `config.json`, allow Node through the firewall if asked, and
  open `http://<the computer's address>:8787`. Everyone on that network can then open it.

If you use a domain name of your own, also add it: `"allowedHosts": ["auction.example.com"]`. Put a login in front of
it, for example in your reverse proxy.

## Settings in config.json

Stop the app before editing. Settings of a single profile are in `profiles/<name>/config.json`, and most of them are
changed on the page.

| Setting | Meaning | Default |
|---|---|---|
| `region` | `eu` or `us`. | `eu` |
| `roleplay` | Use the roleplay realms instead of the normal ones. | off |
| `profiles` | Which profiles to run, for example `["pve", "ally"]`. The others are not started or shown, and their data stays. | all four: `pve`, `ally`, `pvp`, `pvpa` |
| `port` | Port of the page. `node gateway.js --port 9000` also works. The profiles use the ports from 10000 above it, on this computer only. | `8787` |
| `host` | Address to answer on. `0.0.0.0` means every network this computer is on. | `127.0.0.1` |
| `tailscale` | Also answer on this computer's Tailscale address. | off |
| `allowedHosts` | Your own domain names for the page. | none |
| `gameFolder` | The World of Warcraft folder, for reading [Export to file](#how-data-gets-from-the-game-to-the-page). `false` turns that off. | found by itself |

## Updating

Stop the app, then:

- **With Git:** run `git pull` in the app's folder.
- **Without Git:** download the ZIP again and copy its files over the old ones.

Start the app again and reload the page. Your `config.json` and `profiles` are not touched. If the addon changed, copy its
folder into AddOns again; the game keeps your log. Always update the app first: an older page cannot read the export of a
newer addon.

**Coming from the first version, without profiles?** Make a backup, then start the app with `node gateway.js` instead of
`node server.js`, also in your scheduled task or service. It moves your settings and trades into the profile they fit.

## Backing up and moving

The app backs up your trades, gold and settings by itself, at most once an hour, in `profiles/<name>/backups`. That helps
against mistakes, not against a broken disk, so also keep a copy somewhere else. Your Blizzard secret is not in these
files. To put one back, stop the app and run this in its folder, with the name of the profile and the file:

```
node history.js restore profiles/pve/backups/<file>.db.gz profiles/pve/data/prices.db
```

Everything of yours is in `config.json` and the `profiles` folder. To copy the whole app, stop it and copy both. To move to
another computer, install the app there and put both in its folder before starting it. Run only one copy at a time, or your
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
| The page does not open | Check that the terminal still shows the `http://localhost:8787` line. If the port is taken, start with `node gateway.js --port 9000`. |
| "is not in allowedHosts" | You opened the page under a name the app does not know. Use its IP address, or see [other devices](#use-it-from-your-phone-or-another-computer). |
| Blizzard shows an error when you create the client | The name is probably taken. Try a more unusual one. |
| The Blizzard test fails at "sign in" | The client is new (wait 15 minutes), or the ID or secret was copied wrong. Paste both again. |
| Sold per day is empty | The Blizzard feed is not set up, or it has not seen two scans yet. |
| "cannot be read" when starting | There is a typing mistake in that file, often a missing comma or quote. |
| The page says a profile is still starting | Wait a moment. If it stays, look for an error in the terminal. |
| The addon is not listed in game | The path must end in `AddOns/WoWFItemChecker/WoWFItemChecker.toc`, without an extra folder in between. |
| Scan prices finds only some items | Another search stopped it, or the auction house was busy. Press it again. |
| New trades do not show on the page | After **Export to file** you must press **Enter**, as the file is only written when the game reloads. Then look under **More**, **Paste from the addon**: it says what was read last, or [that the game was not found](#if-the-app-does-not-find-the-game). |
| Nothing is read, and the app runs on another computer | It can only read files on its own computer. Use **Export to clipboard** and paste. |
| A sale is missing after an export | Collect its mail in game, then export again. |
| A character's gold is missing or shows 0 | Addons before 1.12 could note 0 gold at logout. Update the addon, log in to each character once, then export again. |

## Files

| File | What it is |
|---|---|
| `gateway.js`, `client.js`, `all.html` | What you start: the page with all profiles |
| `server.js`, `desk.html`, `desk-more.js`, `hours.js` | One profile: the main page and its best hours |
| `saved-file.js`, `desk-file.js` | Finds the game and reads [Export to file](#how-data-gets-from-the-game-to-the-page), and shows it on the page |
| `desk-wide.js`, `desk-wide.css`, `desk-phone.js` | The layouts for computers and phones |
| `desk-craft.js` | Craft cost |
| `history.js` | Daily summaries of prices and sales, and the automatic backup |
| `likely.js` | Estimates which of your auctions have sold |
| `returned.js` | Matches items you cancelled and listed again when the log missed it |
| `money-colors.js` | Colors gold, silver and copper like the game |
| `index.html` | The old page, at `/old` |
| `worklist.js` | How many to buy, and up to what price |
| `similar.js` | [Finds new items](#find-new-items-and-plan-your-buys) that resemble your picks, and follows the test buys |
| `lists.json`, `make-lists.js`, `writ-turnins.json` | The item lists and the script that builds them |
| `addon/WoWFItemChecker` | The in-game addon, "WoWF Auction Log" |
| `docs` | The pictures on this page |
| `wow-auctioneer.service` | Runs the app in the background on Linux |

## Credits and terms

- The app and addon code is under the [MIT license](LICENSE). The license does not cover the item lists
  (`lists.json`, `writ-turnins.json`), the market data or Blizzard's game content.
- Prices, history and recipes: [Umbral Market](https://umbralmarket.com/forever). Their
  [rules](https://umbralmarket.com/forever/developers) ask for a visible "Data by Umbral Market" link, which is at the
  bottom of the app's page. Keep it there, and do not resell the data.
- Order book: Blizzard's Battle.net API, with your own developer client and under Blizzard's terms.
- Writ list and hand-in places: [WoW Forever Market Tools](https://aidvir.github.io/wow-forever-favor/) by aidvir.
  Crate list: guides on wow-professions.com and method.gg.
- This is a non-commercial fan project. It is not affiliated with or endorsed by Blizzard Entertainment.
- World of Warcraft® and Blizzard Entertainment® are trademarks or registered trademarks of Blizzard Entertainment,
  Inc., in the U.S. and/or other countries. The item icons in the pictures and other game content belong to Blizzard.
