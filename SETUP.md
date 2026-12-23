# Setting up your own WoWF Auctioneer

## Requirements

| | |
|---|---|
| Computer | Windows, macOS or Linux. A small always-on machine is ideal, because prices are only collected while the app runs. |
| Software | [Node.js](https://nodejs.org) **22.13 or newer** (the LTS version is fine). Nothing else to install. |
| Memory | About 200 MB while running. |
| Disk | Plan for 1 GB. History is kept for 45 days, then the oldest is dropped. |
| Internet | Access to umbralmarket.com, and to battle.net and blizzard.com if you use the Blizzard feed. |
| Game region | EU or US, any realm type. |
| Optional | A free Blizzard developer client, for the order book and sales per day (step 4). |
| Optional | The in-game addon, to log trades without typing (step 5). |

Check your Node version with `node --version`.

## 1. Get the files

With Git:

```
git clone https://github.com/IgnPilv/wowf-auctioneer.git wow-auctioneer
cd wow-auctioneer
```

Without Git: on the repository page choose **Code**, then **Download ZIP**, and unzip it into a folder of your own.

## 2. Start it

In a terminal in that folder:

```
node server.js
```

Open http://localhost:8787 in a browser. Closing the terminal stops the app. A warning that "SQLite is an experimental
feature" is normal.

The first start creates `config.json` (your settings) and the `data` folder (price history, trade log, credentials).
It watches one example item and checks prices every 15 minutes.

## 3. Choose your realm

At the top of the page set **Region**, **Realm type**, **Buy on** and **Sell on**. They are saved at once. A new copy
starts on EU, PvE, buying on Horde and selling on neutral.

**Cut on sell house** is what the auction house keeps from a sale. The app assumes 15% on neutral and 5% on a faction
house. Compare it with a real sale in game and correct it if it differs.

Use **Check any item** to find items to watch.

## 4. Add your Blizzard credentials (optional, recommended)

Without them you still get prices, history, the scanner, the item lists, tailoring and the trade log. They add the
full order book, sales per day for each auction house, item icons and vendor prices for deposits.

1. Sign in at https://develop.battle.net with your Battle.net account. Blizzard may ask you to add an authenticator.
2. Open **API Access** and choose **Create Client**. Any name will do. If a redirect URL is required, enter
   `http://localhost`. For intended use, write something like "personal tool reading auction house data".
3. Copy the **Client ID** and **Client Secret**.
4. On the app's page open **Blizzard feed: full order book**, paste both and press **Save and test**. Every step
   should say "ok".

They are saved only in `data/blizzard.json` on your computer and sent only to Blizzard. Everyone needs their own:
treat the secret like a password and do not share it.

Sales per day need two scans about an hour apart before the first numbers appear, and about a day to settle.

## 5. Install the addon (optional)

"WoWF Auction Log" writes down what you buy, list, cancel, sell and collect on every character. It only listens. It
does not buy, post or handle mail for you.

1. Copy the folder `addon/WoWFItemChecker` into the game's AddOns folder, normally
   `C:\Program Files (x86)\World of Warcraft\_forever_\Interface\AddOns`.
2. Restart the game. Check that **WoWF Auction Log** is ticked under AddOns on the character screen.
3. After trading, press **Copy log** beside the mailbox or auction house (or type `/wfc`) and press Ctrl+C.
4. Click anywhere on the app's page and press Ctrl+V.

Pasting the same log twice is safe. A sale or an expired auction is logged when you collect its mail.
`/wfc all` copies the whole log, and `/wfc info` shows how much is recorded.

## 6. Keep it running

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

## 7. Use it from your phone or another computer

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
| "is not in allowedHosts" | You opened the page under a name the app does not know. Use its IP address, or see step 7. |
| The Blizzard test fails at "sign in" | The client ID or secret was copied wrong. Paste both again. |
| Sold per day is empty | The Blizzard feed is not set up, or it has not seen two scans yet. |
| Settings you typed into `config.json` disappear | Stop the app before editing the file. A missing comma also makes the app start with default settings. |
| The addon is not listed in game | The path must end in `AddOns/WoWFItemChecker/WoWFItemChecker.toc`, without an extra folder in between. |
