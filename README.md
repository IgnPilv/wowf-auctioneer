<p align="center"><img src="docs/wow-forever-logo.png" alt="World of Warcraft: Forever logo" width="280"></p>

# WoWF Auctioneer

A web page you run on your own computer that watches the World of Warcraft: Forever auction houses.

- Compares two auction houses, for example Horde against neutral, and shows what is worth moving between them.
- Shows prices, history, the full order book and estimated sales per day for the items you watch.
- Keeps a log of your own trades, filled in by hand or pasted from the included in-game addon.
- Shows the best hours and weekdays to buy and sell, tailoring profits, and Merchant's Favor and Craftsman's Writ items.

It needs [Node.js](https://nodejs.org) 22.13 or newer and nothing else. Your data stays on your computer.

## Quick start

```
git clone https://github.com/IgnPilv/wowf-auctioneer.git wow-auctioneer
cd wow-auctioneer
node server.js
```

Then open http://localhost:8787.

**[SETUP.md](SETUP.md) is the full guide:** requirements, installing without Git, realm settings, Blizzard credentials,
the addon, running it all the time, using it from other devices, updating, backups and troubleshooting.

## What is in here

| File | What it is |
|---|---|
| `server.js`, `index.html` | The app |
| `lists.json`, `make-lists.js`, `writ-turnins.json` | The item lists and the script that builds them |
| `addon/WoWFItemChecker` | The in-game addon, "WoWF Auction Log" |
| `docs` | The logo shown above |
| `wow-auctioneer.service` | Runs the app in the background on Linux |

`config.json` and the `data` folder are created on your computer when the app first starts. They hold your settings,
trade log and credentials, and Git ignores them. Do not share them.

## Credits and terms

- Prices, history and recipes: [Umbral Market](https://umbralmarket.com/forever). Their
  [rules](https://umbralmarket.com/forever/developers) ask for a visible "Data by Umbral Market" link, which is at the
  bottom of the page. Keep it there, and do not resell the data.
- Order book: Blizzard's Battle.net API, with your own developer client and under Blizzard's terms.
- Writ list and hand-in places: [WoW Forever Market Tools](https://aidvir.github.io/wow-forever-favor/) by aidvir.
  Crate list: guides on wow-professions.com and method.gg.
- This is a non-commercial fan project. It is not affiliated with or endorsed by Blizzard Entertainment.
- World of Warcraft® and Blizzard Entertainment® are trademarks or registered trademarks of Blizzard Entertainment,
  Inc., in the U.S. and/or other countries. The World of Warcraft: Forever logo belongs to Blizzard and is not covered
  by any license given for this project.
