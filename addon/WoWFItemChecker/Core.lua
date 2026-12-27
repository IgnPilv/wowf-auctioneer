-- WoWF Auction Log: writes down every purchase, listing and cancel at the auction house, and every sale, expiry and
-- purchase mail when it is collected, on every character of this account. It only listens to what the player does.
-- Scan prices looks up the current lowest price of the watched and listed items.
local ADDON, ns = ...
local AH = C_AuctionHouse
local HOURS = { 2, 8, 24 }
local MAX_EVENTS = 20000
local OVERLAP = 2 * 86400 -- a new copy repeats the last two days before the previous one; the page skips what it knows
local session, counter = nil, 0
local posts, buys, takes, cancels = {}, {}, {}, {}
local cp -- the stackable goods purchase in progress
local lastSearch, money, inbox = nil, nil, {}

-- The goblin (neutral) auctioneers belong to neither side.
local function detectHouse()
  local f = UnitFactionGroup('npc')
  if f == 'Horde' or f == 'Alliance' then return f:lower() end
  return 'neutral'
end
local function secret(...)
  if not issecretvalue then return false end
  for i = 1, select('#', ...) do if issecretvalue((select(i, ...))) then return true end end
  return false
end
local function clean(s) return (tostring(s or ''):gsub('|c%x%x%x%x%x%x%x%x', ''):gsub('|r', ''):gsub('[;|\r\n]', ' ')) end
local function num(v) return type(v) == 'number' and ('%.0f'):format(v) or '' end
local function base36(n)
  local d, s = '0123456789abcdefghijklmnopqrstuvwxyz', ''
  repeat local r = n % 36; s = d:sub(r + 1, r + 1) .. s; n = math.floor(n / 36) until n == 0
  return s
end

-- <number>:<unique id>:<time>:<character>:<kind>:<fields...>   Names come last, because they can contain a colon.
local function record(kind, ...)
  local db = ns.db
  if not (db and db.log) then return end
  counter = counter + 1
  db.seq = db.seq + 1
  local parts = { num(db.seq), session .. '.' .. counter, num(GetServerTime()), (clean(UnitName('player')):gsub(':', ' ')), kind }
  for i = 1, select('#', ...) do parts[#parts + 1] = (select(i, ...)) end
  db.log[#db.log + 1] = table.concat(parts, ':')
  while #db.log > MAX_EVENTS do table.remove(db.log, 1) end
end

local function nameOf(id) return clean(id and C_Item.GetItemNameByID(id) or '') end
local function linkInfo(link)
  if type(link) ~= 'string' then return end
  return tonumber(link:match('item:(%d+)')), link:match('%[(.-)%]')
end

---------------------------------------------------------------- buying
local function auctionInfo(auctionID)
  local ok, i = pcall(AH.GetAuctionInfoByID, auctionID)
  if ok and i and i.itemKey then
    local _, name = linkInfo(i.itemLink)
    return i.itemKey.itemID, name
  end
  if lastSearch and AH.GetNumItemSearchResults then
    for n = 1, AH.GetNumItemSearchResults(lastSearch) or 0 do
      local r = AH.GetItemSearchResultInfo(lastSearch, n)
      if r and r.auctionID == auctionID then
        local _, name = linkInfo(r.itemLink)
        return lastSearch.itemID, name
      end
    end
    return lastSearch.itemID
  end
end
local function onPlaceBid(auctionID, amount)
  if secret(auctionID, amount) then return end
  local id, name = auctionInfo(auctionID)
  buys[#buys + 1] = { auction = auctionID, total = amount, id = id, name = name, house = ns.logHouse, at = GetTime() }
end
local function purchaseCompleted(auctionID)
  local at
  for i, b in ipairs(buys) do if b.auction == auctionID then at = i break end end
  if not at and #buys == 1 and GetTime() - buys[1].at < 10 then at = 1 end
  if not at then return end
  local b = table.remove(buys, at)
  record('B', b.house or '', num(b.id), '1', num(b.total), clean(b.name or nameOf(b.id)))
end
local function onStartCommodity(id, qty) cp = { id = id, qty = qty, house = ns.logHouse, at = GetTime() } end
local function onConfirmCommodity(id, qty)
  if not cp or cp.id ~= id then cp = { id = id, house = ns.logHouse } end
  cp.qty, cp.at = qty, GetTime()
end
local function commodityBought()
  if not cp then return end
  local c = cp
  cp = nil
  record('B', c.house or '', num(c.id), num(c.qty), num(c.total), nameOf(c.id))
end

---------------------------------------------------------------- listing
-- What a listing really costs is read from the character's gold, because the amount in the window was not always it.
local function finishPost(i)
  local p = table.remove(posts, i)
  local n = p.commodity and p.qty or #p.auctions
  if #p.auctions == 0 then
    if p.charged == 0 then return end -- never went up
    n = p.qty
  end
  record('L', p.house or '', num(p.id), num(n), num(p.unit), num(p.bid), num(p.hours), num(p.quote), p.charged > 0 and num(p.charged) or '',
    table.concat(p.auctions, ','), clean(p.name or nameOf(p.id)))
end
local function complete(p) return #p.auctions >= (p.commodity and 1 or p.qty) end
local function onPost(commodity, confirm, location, duration, qty, unit, bid)
  if secret(qty, unit, bid) then return end
  if confirm then -- the first try only asked for a confirmation
    for i = #posts, 1, -1 do
      if #posts[i].auctions == 0 and posts[i].charged == 0 then table.remove(posts, i) break end
    end
  end
  local id = C_Item.GetItemID(location)
  local _, name = linkInfo(C_Item.GetItemLink(location))
  local ok, quote
  if commodity then ok, quote = pcall(AH.CalculateCommodityDeposit, id, duration, qty)
  else ok, quote = pcall(AH.CalculateItemDeposit, location, duration, qty) end
  posts[#posts + 1] = { commodity = commodity, id = id, name = name, qty = qty or 1, unit = unit, bid = bid, hours = HOURS[duration],
    quote = ok and quote or nil, house = ns.logHouse, auctions = {}, charged = 0, at = GetTime(), last = GetTime() }
end
local function auctionCreated(auctionID)
  for _, p in ipairs(posts) do
    if not complete(p) then
      p.auctions[#p.auctions + 1], p.last = num(auctionID), GetTime()
      return
    end
  end
end
local function goldSpent(amount)
  if cp and cp.total == amount then return end
  for _, b in ipairs(buys) do if b.total == amount then return end end
  local p
  for _, q in ipairs(posts) do if not (complete(q) and q.charged > 0) then p = q break end end
  p = p or posts[#posts]
  if p then p.charged, p.last = p.charged + amount, GetTime() end
end

---------------------------------------------------------------- cancelling
local own, gone = {}, {} -- the auctions last shown as the player's own, and the ones whose cancel is in the log
local function rememberOwn()
  for _, a in ipairs(AH.GetOwnedAuctions() or {}) do
    if not secret(a.auctionID, a.quantity, a.buyoutAmount) and a.auctionID and a.itemKey then
      local _, name = linkInfo(a.itemLink)
      own[a.auctionID] = { id = a.itemKey.itemID, qty = a.quantity, price = a.buyoutAmount, name = name }
    end
  end
end
local function ownAuction(auctionID)
  rememberOwn() -- the number changes when part of a stack sells
  local a = own[auctionID] or {}
  return { auction = auctionID, house = ns.logHouse, at = GetTime(), id = a.id, qty = a.qty, price = a.price, name = a.name }
end
local function onCancel(auctionID)
  local c = ownAuction(auctionID)
  local ok, cost = pcall(AH.GetCancelCost, auctionID)
  c.cost = ok and cost or nil
  cancels[#cancels + 1] = c
end
local back = {} -- how many of each item the logged cancels still have to bring back by mail
local function logCancel(c)
  gone[c.auction] = true
  if c.id then back[c.id] = (back[c.id] or 0) + (c.qty or 1) end
  record('C', c.house or '', num(c.auction), num(c.id), num(c.qty), num(c.price), num(c.cost), clean(c.name or nameOf(c.id)))
end
-- The game reports an auction as cancelled also when it sold, in full or in part. So only a cancel the player clicked is
-- logged. One whose click was not seen is found by the page, from the item that comes back by mail.
local function canceled(auctionID)
  local at, c
  local known = auctionID and auctionID ~= 0
  if known and gone[auctionID] then return end
  for i, x in ipairs(cancels) do if x.auction == auctionID then at = i break end end
  if not at and not known and #cancels == 1 then at = 1 end
  if at then c = table.remove(cancels, at) end
  if not c then return end
  logCancel(c)
end
-- Now and then the game does not confirm a cancel. Once more of an item comes back by mail than the logged cancels explain,
-- the click that waits for its answer was a real cancel, and it is logged just before the mail.
local function cameBack(id, count)
  if (back[id] or 0) < count then
    for i, c in ipairs(cancels) do if c.id == id then logCancel(table.remove(cancels, i)) break end end
  end
  back[id] = math.max(0, (back[id] or 0) - count)
end

---------------------------------------------------------------- the mailbox
local patterns
local function subjectKind(subject)
  if not patterns then
    patterns = {}
    for kind, s in pairs({ E = AUCTION_EXPIRED_MAIL_SUBJECT or 'Auction expired: %s', X = AUCTION_REMOVED_MAIL_SUBJECT or 'Auction canceled: %s' }) do
      patterns[kind] = '^' .. s:gsub('[%^%$%(%)%.%[%]%*%+%-%?]', '%%%0'):gsub('%%s', '.+') .. '$'
    end
  end
  for kind, p in pairs(patterns) do if (subject or ''):match(p) then return kind end end
end
local function attachment(index, a)
  local name, id, _, count = GetInboxItem(index, a)
  if id and not secret(name, id, count) then return { id = id, name = name, count = (count and count > 0) and count or 1 } end
end
-- Everything about one mail that matters here; nil for a mail that has nothing to do with the auction house.
local function readMail(index)
  local _, _, _, subject, cash, cod, daysLeft, items = GetInboxHeaderInfo(index)
  if secret(subject, cash, cod, daysLeft) or (cod or 0) > 0 then return end
  local kind, name, _, bid, buyout, deposit, cut, _, _, _, count = GetInboxInvoiceInfo(index)
  if secret(kind, name, bid, buyout, deposit, cut, count) then return end
  local m = { subject = tostring(subject), money = cash or 0 }
  if kind == 'seller' then m.kind = 'S'
  elseif kind == 'buyer' then m.kind = 'W'
  elseif not kind then m.kind = subjectKind(subject) end
  if not m.kind then return m end
  m.name, m.bid, m.buyout, m.deposit, m.cut, m.count = name, bid, buyout, deposit, cut, count
  -- auction mail is kept for 30 days, so the days left tell when it arrived
  local now = GetServerTime()
  m.arrived = daysLeft and math.min(now, now - math.floor((30 - daysLeft) * 86400)) or now
  m.att = {}
  if m.kind ~= 'S' then for a = 1, ATTACHMENTS_MAX_RECEIVE or 16 do m.att[a] = attachment(index, a) end end
  return m
end
local function readInbox()
  local out = {}
  for i = 1, GetInboxNumItems() or 0 do out[i] = readMail(i) end
  return out
end
-- A click on a mail proves nothing: a full bag, or an item you can carry only one of, leaves it in the mailbox. So every
-- take waits here until the mailbox itself shows that its gold or item is gone, and is dropped if that does not happen.
local seen, gains, closing, mailbox = {}, {}, nil, false
local function moneyKey(m) return table.concat({ 'S', m.subject, m.money, tostring(m.bid), tostring(m.count) }, '|') end
local function itemKey(m, it) return table.concat({ m.kind, m.subject, it.id, it.count }, '|') end
local function tally(list)
  local n = {}
  for _, m in pairs(list) do
    if m.kind == 'S' then
      if m.money > 0 then n[moneyKey(m)] = (n[moneyKey(m)] or 0) + 1 end
    elseif m.kind then
      for _, it in pairs(m.att) do n[itemKey(m, it)] = (n[itemKey(m, it)] or 0) + 1 end
    end
  end
  return n
end
local function useGain(amount)
  for i, g in ipairs(gains) do if g == amount then table.remove(gains, i) return true end end
end
local function commit(at)
  local e = table.remove(takes, at)
  local m, it = e.mail, e.item
  if not it then
    useGain(m.money)
    return record('S', num(m.arrived), num(m.count or 1), num(m.bid), num(m.buyout), num(m.deposit), num(m.cut), num(m.money), clean(m.name))
  end
  for _, o in ipairs(takes) do if o.item and o.item.id == it.id and o.have <= e.have then o.have = o.have + it.count end end
  if m.kind == 'W' then record('W', num(m.arrived), num(it.id), num(it.count), num(m.count), num(m.bid), clean(it.name))
  else
    if m.kind == 'X' then cameBack(it.id, it.count) end
    record(m.kind, num(m.arrived), num(it.id), num(it.count), clean(it.name))
  end
end
local function have(id) return C_Item.GetItemCount and C_Item.GetItemCount(id) or 0 end
local function onTake(what, index, slot)
  local m, before = readMail(index), inbox[index]
  if before and before.kind then -- the game may already have cleared the mail when this runs
    slot = slot or 1
    if not (m and m.kind) or (before.kind == 'S' and m.money <= 0) or (what == 'item' and before.att[slot] and not m.att[slot]) then m = before end
  end
  if not (m and m.kind) then return end
  local function add(item)
    local key = item and itemKey(m, item) or moneyKey(m)
    takes[#takes + 1] = { key = key, mail = m, item = item, at = GetTime(), have = item and have(item.id) or 0 }
  end
  if m.kind == 'S' then
    if what ~= 'item' and m.money > 0 then add() end
  elseif what == 'item' then
    if m.att[slot or 1] then add(m.att[slot or 1]) end
  elseif what == 'all' then
    for a = 1, ATTACHMENTS_MAX_RECEIVE or 16 do if m.att[a] then add(m.att[a]) end end
  end
end
-- Reads the mailbox again and books as many takes of each kind as have really left it.
local function mailboxChanged()
  inbox = readInbox()
  local now = tally(inbox)
  for key, before in pairs(seen) do
    for _ = 1, before - (now[key] or 0) do
      local pick
      for i, e in ipairs(takes) do
        if e.key == key then
          pick = pick or i
          local still = false -- prefer a mail that is no longer there over one that failed
          for _, m in pairs(inbox) do if m.subject == e.mail.subject and math.abs((m.arrived or 0) - e.mail.arrived) <= 1 then still = true end end
          if not still then pick = i break end
        end
      end
      if pick then commit(pick) end
    end
  end
  seen = now
end
local function settle(all)
  if all then -- the mailbox is closed: gold or items that did arrive are the only proof left
    for i = #takes, 1, -1 do
      local e = takes[i]
      if e then
        if e.item and have(e.item.id) - e.have >= e.item.count or not e.item and useGain(e.mail.money) then commit(i) else table.remove(takes, i) end
      end
    end
    wipe(gains)
    return
  end
  mailboxChanged()
  for i = #takes, 1, -1 do if GetTime() - takes[i].at > 10 then table.remove(takes, i) end end
end

---------------------------------------------------------------- what each character has
-- Counts of items that can still be sold (not soulbound): bags at any time, bank and mailbox as last opened.
local bagIDs, bankIDs
local function findContainers()
  bagIDs, bankIDs = {}, {}
  for name, id in pairs(Enum and Enum.BagIndex or {}) do
    local n = name:lower()
    if n == 'bank' or n == 'reagentbank' or n:match('^bankbag_%d') or n:match('^characterbanktab_%d') then bankIDs[#bankIDs + 1] = id
    elseif n == 'backpack' or n == 'reagentbag' or n:match('^bag_%d') then bagIDs[#bagIDs + 1] = id end
  end
  if #bagIDs == 0 then bagIDs = { 0, 1, 2, 3, 4 } end
  if #bankIDs == 0 then bankIDs = { -1, 5, 6, 7, 8, 9, 10, 11 } end
end
local function countContainers(ids)
  local out = {}
  for _, bag in ipairs(ids) do
    for slot = 1, C_Container.GetContainerNumSlots(bag) or 0 do
      local i = C_Container.GetContainerItemInfo(bag, slot)
      if i and not secret(i.itemID, i.stackCount, i.isBound) and i.itemID and not i.isBound then
        out[i.itemID] = (out[i.itemID] or 0) + (i.stackCount or 1)
      end
    end
  end
  return out
end
local function countMail()
  local out = {}
  for i = 1, GetInboxNumItems() or 0 do
    local cod = select(6, GetInboxHeaderInfo(i))
    if not secret(cod) and (cod or 0) == 0 then
      for a = 1, ATTACHMENTS_MAX_RECEIVE or 16 do
        local it = attachment(i, a)
        if it then out[it.id] = (out[it.id] or 0) + it.count end
      end
    end
  end
  return out
end
local function saveStock(place, items)
  local who = UnitName('player')
  if not (ns.db and ns.db.stock and who) or secret(who) then return end
  local s = ns.db.stock[who] or {}
  ns.db.stock[who] = s
  s[place], s[place .. 'At'] = items, GetServerTime()
end
local stale, bankOpen = {}, false
local function refreshStock()
  if not bagIDs then findContainers() end
  if stale.bags then stale.bags = nil; saveStock('bags', countContainers(bagIDs)) end
  if stale.bank then stale.bank = nil; if bankOpen then saveStock('bank', countContainers(bankIDs)) end end
  if stale.mail then stale.mail = nil; saveStock('mail', countMail()) end
end
-- I:<character>:<bags read at>:<bank read at>:<mailbox read at>:<item>=<bags>/<bank>/<mailbox>,...
local function stockLines(out)
  for who, s in pairs(ns.db.stock) do
    local ids, items = {}, {}
    for _, place in ipairs({ 'bags', 'bank', 'mail' }) do for id in pairs(s[place] or {}) do ids[id] = true end end
    for id in pairs(ids) do
      items[#items + 1] = ('%d=%d/%d/%d'):format(id, (s.bags or {})[id] or 0, (s.bank or {})[id] or 0, (s.mail or {})[id] or 0)
    end
    table.sort(items)
    out[#out + 1] = table.concat({ 'I', (clean(who):gsub(':', ' ')), num(s.bagsAt), num(s.bankAt), num(s.mailAt), table.concat(items, ',') }, ':')
  end
end

---------------------------------------------------------------- how much gold each character has
-- The gold in hand, and gold one of the player's own characters sent that is not collected yet, so it is never missing
-- while it travels. ns.db.gold[<character>] = { amount, mail = <seen in the mailbox>, got = <the same mails, counted> }
local sending -- the gold in the mail that is being sent
local function short(name) return (clean(name):match('^[^-]*'):gsub(':', ' '):lower()) end
local function isOwn(name)
  for _, t in ipairs({ ns.db.stock, ns.db.gold }) do for who in pairs(t) do if short(who) == short(name) then return true end end end
  return false
end
local function myGold()
  local who = UnitName('player')
  if not (ns.db and ns.db.gold and who) or secret(who) then return end
  ns.db.gold[who] = ns.db.gold[who] or {}
  return ns.db.gold[who], who
end
-- While the character logs out, also on /reload, the game reports 0 gold. That is no reading, and neither is a 0 in the
-- first seconds after entering the world.
local leaving, entered = false, 0
local function saveGold()
  if leaving then return end
  local g, now = myGold(), GetMoney()
  if g and not secret(now) and type(now) == 'number' and (now > 0 or GetTime() - entered > 3) then g.amount = now end
end
local function onSendMail(to)
  local amount = GetSendMailMoney and GetSendMailMoney()
  sending = nil
  if to and not secret(to, amount) and (amount or 0) > 0 and isOwn(to) then sending = { to = short(to), amount = amount } end
end
local function mailSent()
  if sending then sending.at = GetServerTime(); table.insert(ns.db.sent, sending) end
  sending = nil
end
-- Gold from an own character is on its way until it shows up in this mailbox; from then on the mailbox itself tells.
local function saveMailGold()
  local g, who = myGold()
  if not g then return end
  local shown, total = GetInboxNumItems()
  local sum, got = 0, {}
  for i = 1, shown or 0 do
    local _, _, sender, _, cash, cod = GetInboxHeaderInfo(i)
    if secret(sender, cash, cod) then return end
    if sender and (cash or 0) > 0 and (cod or 0) == 0 and not GetInboxInvoiceInfo(i) and isOwn(sender) then
      local key = short(sender) .. '|' .. num(cash)
      sum, got[key] = sum + cash, (got[key] or 0) + 1
      if got[key] > (g.got and g.got[key] or 0) then
        for n, x in ipairs(ns.db.sent) do if x.to == short(who) and x.amount == cash then table.remove(ns.db.sent, n) break end end
      end
    end
  end
  g.mail, g.got = sum, got
  if (total or 0) <= (shown or 0) then -- nothing is hidden: what was sent hours ago and is not here has been taken out
    for n = #ns.db.sent, 1, -1 do
      if ns.db.sent[n].to == short(who) and GetServerTime() - ns.db.sent[n].at > 2 * 3600 then table.remove(ns.db.sent, n) end
    end
  end
end
-- G:<character>:<read at>:<gold in hand>:<own gold on its way or in the mailbox>   All in copper.
-- No gold at all is written as 00: the page takes a single 0 for the false reading that versions 1.8 to 1.11 made at logout.
local function goldLines(out)
  if posts[1] or takes[1] then return end -- gold moved a moment ago, and what for is not in the log yet
  saveGold()
  for who, g in pairs(ns.db.gold) do
    local mail = g.mail or 0
    for _, x in ipairs(ns.db.sent) do if x.to == short(who) then mail = mail + x.amount end end
    if g.amount then out[#out + 1] = table.concat({ 'G', (clean(who):gsub(':', ' ')), num(GetServerTime()), g.amount == 0 and '00' or num(g.amount), num(mail) }, ':') end
  end
end

---------------------------------------------------------------- sold auctions whose gold is still on its way
-- The game lists them under My Auctions until the mail comes, about an hour later. The list is asked for when the auction
-- house opens and again before the log is copied; it is kept per character and auction house, with the time it was read.
-- The auctions still up are kept with it, so the page can compare them with its own and tell when the two differ.
local ownedAt, ownedSeq, afterOwned, askOwned = 0, nil, nil, nil
local function saveSold()
  ownedAt, ownedSeq = GetTime(), ns.db.seq
  local who, now, sold, up = UnitName('player'), GetServerTime(), {}, {}
  if not (ns.atAuction and who) or secret(who) then return end
  for _, a in ipairs(AH.GetOwnedAuctions() or {}) do
    local amount = not secret(a.buyoutAmount, a.bidAmount) and ((a.buyoutAmount or 0) > 0 and a.buyoutAmount or a.bidAmount) or nil
    if not a.itemKey or secret(a.itemKey.itemID, a.status, a.quantity, a.buyoutAmount, a.bidAmount, a.timeLeftSeconds, a.auctionID) then
      up = nil -- a list with holes is no use for comparing
    elseif a.status ~= Enum.AuctionStatus.Sold then
      if up then up[#up + 1] = { a.itemKey.itemID, a.quantity or 1, amount or 0, a.auctionID } end
    else
      if amount then sold[#sold + 1] = { a.itemKey.itemID, a.quantity or 1, amount, now + (a.timeLeftSeconds or 3600), a.auctionID } end
    end
  end
  ns.db.sold[who] = ns.db.sold[who] or {}
  ns.db.sold[who][ns.logHouse] = { at = now, items = sold, up = up }
end
local function ownedReady()
  local fn = afterOwned
  afterOwned, askOwned = nil, nil
  if fn then fn() end
end
-- Calls fn once the list is fresh, or after 2 seconds without an answer.
function ns.WithSold(fn)
  if not ns.atAuction or GetTime() - ownedAt < 5 and ownedSeq == ns.db.seq or ns.ScanProgress() then return fn() end
  afterOwned, askOwned = fn, { now = true, till = GetTime() + 2 }
end
local function soldTick()
  if askOwned.now and AH.IsThrottledMessageSystemReady() and not ns.ScanProgress() then
    askOwned.now = false
    AH.QueryOwnedAuctions({})
  elseif GetTime() > askOwned.till then ownedReady() end
end
-- P:<character>:<house>:<read at>:<item>=<number>/<incoming amount>/<gold arrives at>/<auction>,...
local function soldLines(out)
  for who, houses in pairs(ns.db.sold) do
    for house, s in pairs(houses) do
      local items = {}
      for _, x in ipairs(s.items) do items[#items + 1] = ('%s=%s/%s/%s/%s'):format(num(x[1]), num(x[2]), num(x[3]), num(x[4]), num(x[5])) end
      out[#out + 1] = table.concat({ 'P', (clean(who):gsub(':', ' ')), house, num(s.at), table.concat(items, ',') }, ':')
    end
  end
end

-- A:<character>:<house>:<read at>:<item>=<number>/<price>/<auction>,... the auctions still up
local function upLines(out)
  if posts[1] then return end -- one was posted a moment ago and is not in the log yet
  for who, houses in pairs(ns.db.sold) do
    for house, s in pairs(houses) do
      if s.up then
        local items = {}
        for _, x in ipairs(s.up) do items[#items + 1] = ('%s=%s/%s/%s'):format(num(x[1]), num(x[2]), num(x[3]), num(x[4])) end
        out[#out + 1] = table.concat({ 'A', (clean(who):gsub(':', ' ')), house, num(s.at), table.concat(items, ',') }, ':')
      end
    end
  end
end

---------------------------------------------------------------- the text for the page
-- WFA1;<time the log started>;<event>;...;<what each character has>;...;<sold, gold on its way>;...;<still up>;...;<gold>;...;END<count>
function ns.LogText(everything, since)
  if mailbox and takes[1] then pcall(settle, false) end
  local db, out = ns.db, {}
  local from = since or (not everything and db.copiedAt and db.copiedAt - OVERLAP or 0)
  for _, line in ipairs(db.log) do
    local seq, t = line:match('^(%d+):[^:]+:(%d+):')
    if tonumber(t) >= from or not since and tonumber(seq) > (db.copiedSeq or 0) then out[#out + 1] = line end
  end
  local events = #out
  if stale.bags and not leaving then pcall(refreshStock) end
  stockLines(out)
  soldLines(out)
  upLines(out)
  goldLines(out)
  if #out == 0 then return end
  return ('WFA1;%s;%s;END%d'):format(num(db.logStart), table.concat(out, ';'), #out), events, db.seq
end
-- Export to file: the same texts the copy boxes give, kept in the saved variables (outLog, outPrices), which the game
-- writes to disk on /reload and on logout. Any program may read them from there; the addon itself sends nothing anywhere.
-- outLog holds the last OUT_DAYS days, so a reader that missed one export gets it with the next; the page never adds
-- an entry twice. Nothing is marked as copied.
local OUT_DAYS = 3
function ns.SaveOut()
  local db = ns.db
  if not db then return end
  local ok, text = pcall(ns.LogText, false, GetServerTime() - OUT_DAYS * 86400)
  db.outLog = ok and text or nil
  db.outAt, db.outN = GetServerTime(), (db.outN or 0) + 1
end
-- Everything in one text: the log, then the newest price scan of each auction house that was not copied yet. The two
-- parts are the same texts as on their own, with a space between them.
function ns.FullText(everything)
  local log, events, upTo = ns.LogText(everything)
  local parts, scans = { log }, {}
  for house, s in pairs(ns.db.scans) do
    if GetServerTime() - s.at > 20 * 3600 then ns.db.scans[house] = nil -- the page takes no prices older than a day
    elseif everything or not s.copied then parts[#parts + 1] = s.text; scans[#scans + 1] = s end
  end
  if #parts == 0 then return end
  return table.concat(parts, ' '), events or 0, function()
    if upTo then ns.LogCopied(upTo) end
    for _, s in ipairs(scans) do s.copied = true end
  end
end
function ns.LogCopied(upTo) ns.db.copiedAt, ns.db.copiedSeq = GetServerTime(), upTo end
function ns.LogNew() return ns.db and ns.db.seq and ns.db.seq - (ns.db.copiedSeq or 0) or 0 end

---------------------------------------------------------------- current prices of the watched and listed items
-- Started by the player with the Scan prices button, or with /wfc scan. It only searches: it never buys, bids, posts or cancels.
local BATCH = 100         -- more items than this in one request can disconnect the player
local ANSWER_TIMEOUT = 10 -- seconds to wait for the auction house to answer
local READY_TIMEOUT = 30  -- seconds to wait for the game to allow another request
local scan                -- the scan in progress, or nil
local ours                -- true while the scan itself searches, so the hooks can tell its searches from others

-- The watched items, copied from the page. WFL1;<id>:<name>;...;END<count>
function ns.SetWatched(text)
  local body, count = (text or ''):gsub('[\r\n]', ''):match('^%s*WFL1;(.*);END(%d+)%s*$')
  if not body then return nil, 'That is not the watched list. Press "Copy watched list" on the page and try again.' end
  local list = {}
  for id, name in body:gmatch('(%d+):([^;]*)') do list[#list + 1] = { id = tonumber(id), name = name } end
  if #list == 0 or #list ~= tonumber(count) then return nil, 'The list is damaged. Copy it again.' end
  ns.db.watched, ns.db.watchedAt = list, GetServerTime()
  return #list
end
-- Watched items first, then what any character still has on auction.
function ns.ScanItems()
  local out, seen = {}, {}
  local function add(id, name)
    if id and not seen[id] then seen[id] = true; out[#out + 1] = { id = id, name = name } end
  end
  for _, w in ipairs(ns.Watched()) do add(w.id, w.name) end
  local now = GetServerTime()
  for i = #ns.db.log, 1, -1 do
    local line = ns.db.log[i]
    if now - (tonumber(line:match('^%d+:[^:]+:(%d+):')) or now) > 86400 then break end -- no auction runs longer
    local t, id, hours, name = line:match('^%d+:[^:]+:(%d+):[^:]*:L:[^:]*:(%d+):[^:]*:[^:]*:[^:]*:(%d*):[^:]*:[^:]*:[^:]*:(.*)$')
    if t and tonumber(t) + (tonumber(hours) or 24) * 3600 > now then add(tonumber(id), name) end
  end
  for _, a in ipairs(AH.GetOwnedAuctions and AH.GetOwnedAuctions() or {}) do
    if a.itemKey and a.status ~= 1 then add(a.itemKey.itemID) end -- 1: sold, waiting for the mail
  end
  return out
end
function ns.ScanProgress() return scan and scan.done, scan and #scan.items end

-- WFP1;<character>;<house>;<time>;<id>:<lowest price>:<number listed>;...;END<count>
-- Price 0: nothing listed with a buyout. Both empty: the auction house gave no answer for that item.
local function finish(problem)
  local s = scan
  scan = nil
  local out, answers = {}, 0
  for _, it in ipairs(s.items) do
    local r = s.results[it.id]
    if r then answers = answers + 1 end
    out[#out + 1] = r and ('%d:%s:%s'):format(it.id, num(r.price or 0), num(r.price and r.qty or 0)) or it.id .. '::'
  end
  local text = answers > 0 and ('WFP1;%s;%s;%s;%s;END%d'):format(clean(UnitName('player')), s.house, num(s.at), table.concat(out, ';'), #out)
  if text then
    ns.db.outPrices = text -- kept for SaveOut
    ns.db.scans[s.house] = { text = text, at = s.at } -- kept for the next export, also one on another character
  end
  ns.ScanFinished(text, answers, #out, problem)
end
local function send(kind) scan.want, scan.wantSince, scan.awaiting = kind, GetTime(), false end
local function sorts() return { { sortOrder = Enum.AuctionHouseSortOrder.Price, reverseSort = false } } end
local function transmit()
  local kind = scan.want
  scan.want, scan.awaiting, scan.sentAt = nil, true, GetTime()
  ours = true
  local ok, err
  if kind == 'batch' then
    local keys = {}
    for i = scan.from, math.min(scan.from + BATCH - 1, #scan.items) do keys[#keys + 1] = AH.MakeItemKey(scan.items[i].id) end
    ok, err = pcall(AH.SearchForItemKeys, keys, sorts())
  elseif kind == 'name' then
    local it, filters = scan.queue[scan.pos], {}
    for _, k in ipairs({ 'PoorQuality', 'CommonQuality', 'UncommonQuality', 'RareQuality', 'EpicQuality', 'LegendaryQuality' }) do
      filters[#filters + 1] = Enum.AuctionHouseFilter and Enum.AuctionHouseFilter[k]
    end
    ok, err = pcall(AH.SendBrowseQuery, { searchString = C_Item.GetItemNameByID(it.id) or it.name, minLevel = 0, maxLevel = 0, filters = filters, itemClassFilters = {}, sorts = sorts() })
  else
    ok, err = pcall(AH.RequestMoreBrowseResults)
  end
  ours = false
  if not ok then ns.lastError = tostring(err); ns.ScanFailed() end
end
-- Takes over the loaded results for the wanted items. An item with random endings has several entries.
local function collect()
  local found, any = {}, false
  for _, r in ipairs(AH.GetBrowseResults() or {}) do
    any = true
    local id = r.itemKey and r.itemKey.itemID
    if id and scan.wanted[id] and not scan.results[id] and (r.totalQuantity or 0) > 0 then
      local f = found[id] or { qty = 0 }
      f.qty = f.qty + r.totalQuantity
      if (r.minPrice or 0) > 0 and (not f.price or r.minPrice < f.price) then f.price = r.minPrice end
      found[id] = f
    end
  end
  for id, f in pairs(found) do scan.results[id] = f; scan.done = scan.done + 1 end
  return any
end
local function nextName()
  scan.pos, scan.tries = scan.pos + 1, 0
  while scan.queue[scan.pos] and (scan.results[scan.queue[scan.pos].id] or not (C_Item.GetItemNameByID(scan.queue[scan.pos].id) or scan.queue[scan.pos].name)) do scan.pos = scan.pos + 1 end
  if not scan.queue[scan.pos] then return finish() end
  ns.ScanChanged()
  send('name')
end
-- What the big requests did not return is looked up by name: it may be listed under another version (gear), or not at all.
local function nextBatch()
  scan.from, scan.tries = scan.from + BATCH, 0
  if scan.from <= #scan.items then ns.ScanChanged(); return send('batch') end
  scan.queue, scan.pos = {}, 0
  for _, it in ipairs(scan.items) do if not scan.results[it.id] then scan.queue[#scan.queue + 1] = it end end
  nextName()
end
local function answerComplete()
  local any = collect()
  if not scan.queue then return nextBatch() end
  local id = scan.queue[scan.pos].id
  if not scan.results[id] then
    -- other items came back: this can be a late answer to an earlier request, so ask once more before saying "none"
    if any and scan.tries == 0 then scan.tries = 1; return send('name') end
    if not scan.late then
      scan.results[id] = {}
      scan.done = scan.done + 1
    end
  end
  scan.fails = 0
  nextName()
end
function ns.ScanFailed()
  -- the answer may still come and be taken for the next one, so from here on "nothing listed" is not certain
  scan.awaiting, scan.late = false, true
  if scan.tries == 0 then scan.tries = 1; return send(scan.queue and 'name' or 'batch') end
  if not scan.queue then return nextBatch() end
  scan.fails = (scan.fails or 0) + 1
  if scan.fails >= 3 then return finish('The auction house stopped answering.') end
  nextName()
end
function ns.StartScan()
  if scan or not ns.atAuction then return end
  local items = ns.ScanItems()
  if #items == 0 then return false end
  -- the time of the start, on the game's clock, so it compares with the page's scan times
  scan = { items = items, wanted = {}, results = {}, done = 0, from = 1 - BATCH, house = ns.logHouse, at = GetServerTime() }
  for _, it in ipairs(items) do scan.wanted[it.id] = true end
  nextBatch()
  return true
end
-- The player or another addon searched. Never fight over the results list.
local function otherSearch()
  if scan and not ours then finish('Another search stopped the scan.') end
end
local function answered()
  if not (scan and scan.awaiting) then return end
  scan.awaiting = false
  if AH.HasFullBrowseResults() then return answerComplete() end
  if scan.queue then -- one name can match many items; stop as soon as ours is there
    for _, r in ipairs(AH.GetBrowseResults() or {}) do
      if r.itemKey and r.itemKey.itemID == scan.queue[scan.pos].id then return answerComplete() end
    end
  end
  send('more')
end
local function scanTick()
  local now = GetTime()
  if scan.want then
    if AH.IsThrottledMessageSystemReady() then transmit()
    elseif now - scan.wantSince > READY_TIMEOUT then finish('The auction house is busy.') end
  elseif scan.awaiting and now - scan.sentAt > ANSWER_TIMEOUT then ns.ScanFailed() end
end

---------------------------------------------------------------- wiring
local function hook(t, name, fn)
  local target = t or _G
  if target[name] then
    hooksecurefunc(target, name, function(...)
      local ok, err = pcall(fn, ...) -- a mistake here must never disturb buying, posting or the mail
      if not ok then ns.lastError = tostring(err) end
    end)
  end
end

local f = CreateFrame('Frame')
local on = {}
function on.ADDON_LOADED(name)
  if name ~= ADDON then return end
  WoWFItemCheckerDB = WoWFItemCheckerDB or {}
  local db = WoWFItemCheckerDB
  db.list = nil -- left over from the price check of version 0.2
  db.log, db.seq, db.logStart = db.log or {}, db.seq or 0, db.logStart or GetServerTime()
  db.stock, db.sold = db.stock or {}, db.sold or {}
  db.gold, db.sent = db.gold or {}, db.sent or {}
  db.scans = db.scans or {}
  if not db.goldFixed then -- a 0 from before 1.12 may be the false reading at logout: unknown until that character logs in
    for _, g in pairs(db.gold) do if g.amount == 0 then g.amount = nil end end
    db.goldFixed = true
  end
  if db.work then -- the work list of versions 1.11 to 1.16: only its watched items are still used
    local list = {}
    for _, l in ipairs(db.work.lists or {}) do for _, w in ipairs(l.watched or {}) do list[#list + 1] = w end end
    if #list > 0 and (db.work.made or 0) >= (db.watchedAt or 0) then db.watched, db.watchedAt = list, db.work.made end
    db.work = nil
  end
  ns.db = db
  -- a new session name each time, so ids stay unique even if a crash lost the last events
  session, counter = base36(GetServerTime()) .. base36(math.random(0, 1295)), 0
  hook(AH, 'PlaceBid', onPlaceBid)
  hook(AH, 'SendSearchQuery', function(key) lastSearch = key end)
  hook(AH, 'StartCommoditiesPurchase', onStartCommodity)
  hook(AH, 'ConfirmCommoditiesPurchase', onConfirmCommodity)
  hook(AH, 'PostItem', function(l, d, q, bid, buyout) onPost(false, false, l, d, q, buyout, bid) end)
  hook(AH, 'ConfirmPostItem', function(l, d, q, bid, buyout) onPost(false, true, l, d, q, buyout, bid) end)
  hook(AH, 'PostCommodity', function(l, d, q, unit) onPost(true, false, l, d, q, unit) end)
  hook(AH, 'ConfirmPostCommodity', function(l, d, q, unit) onPost(true, true, l, d, q, unit) end)
  hook(AH, 'CancelAuction', onCancel)
  for _, fn in ipairs({ 'SendBrowseQuery', 'SearchForItemKeys', 'SearchForFavorites' }) do hook(AH, fn, otherSearch) end
  hook(nil, 'SendMail', onSendMail)
  hook(nil, 'TakeInboxMoney', function(i) onTake('money', i) end)
  hook(nil, 'TakeInboxItem', function(i, a) onTake('item', i, a) end)
  hook(nil, 'AutoLootMailItem', function(i) onTake('all', i) end)
end
function on.PLAYER_LEAVING_WORLD() leaving = true end
function on.PLAYER_ENTERING_WORLD() leaving, entered = false, GetTime(); money = GetMoney(); saveGold(); stale.bags = true end
function on.BAG_UPDATE_DELAYED() stale.bags, stale.bank = true, bankOpen end
function on.BANKFRAME_OPENED() bankOpen, stale.bank = true, true end
function on.PLAYERBANKSLOTS_CHANGED() stale.bank = true end
function on.BANKFRAME_CLOSED() bankOpen, stale.bank = false, nil end
function on.PLAYER_MONEY()
  local now = GetMoney()
  saveGold()
  local d = now - (money or now)
  money = now
  if d < 0 then return goldSpent(-d) end
  for _, e in ipairs(takes) do if not e.item and e.mail.money == d then gains[#gains + 1] = d return end end
end
function on.AUCTION_HOUSE_SHOW() ns.logHouse, ns.atAuction = detectHouse(), true; ownedAt, askOwned = 0, { now = true, till = GetTime() + 30 }; money = GetMoney(); if ns.ShowButton then ns.ShowButton(AuctionHouseFrame) end end
function on.OWNED_AUCTIONS_UPDATED() rememberOwn(); if AH.HasFullOwnedAuctionResults() then saveSold(); ownedReady() end end
function on.AUCTION_HOUSE_CLOSED() ns.atAuction = false; ownedReady(); if scan then finish('The auction house was closed.') end end
on.AUCTION_HOUSE_BROWSE_RESULTS_UPDATED = answered
on.AUCTION_HOUSE_BROWSE_RESULTS_ADDED = answered
function on.AUCTION_HOUSE_BROWSE_FAILURE() if scan and scan.awaiting then ns.ScanFailed() end end
on.AUCTION_HOUSE_THROTTLED_MESSAGE_DROPPED = on.AUCTION_HOUSE_BROWSE_FAILURE
on.AUCTION_HOUSE_PURCHASE_COMPLETED = purchaseCompleted
function on.COMMODITY_PRICE_UPDATED(_, total) if cp and not secret(total) then cp.total = total end end
on.COMMODITY_PURCHASE_SUCCEEDED = commodityBought
function on.COMMODITY_PURCHASE_FAILED() cp = nil end
on.AUCTION_HOUSE_AUCTION_CREATED = auctionCreated
on.AUCTION_CANCELED = canceled
function on.MAIL_SHOW() money = GetMoney(); if closing then settle(true) end; closing, mailbox = nil, true; wipe(takes); wipe(gains); inbox = readInbox(); seen = tally(inbox); if ns.ShowButton then ns.ShowButton(MailFrame) end end
on.MAIL_SEND_SUCCESS = mailSent
function on.MAIL_FAILED() sending = nil end
function on.MAIL_INBOX_UPDATE() if mailbox then mailboxChanged(); saveMailGold(); stale.mail = true end end
function on.MAIL_CLOSED()
  if mailbox then closing = GetTime() end -- the last gold or item may still be arriving
  mailbox = false
  stale.mail = nil -- the mailbox can no longer be read
end
function on.PLAYER_LOGOUT()
  leaving = true
  while posts[1] do finishPost(1) end
  settle(true)
  ns.SaveOut()
end
f:SetScript('OnEvent', function(_, event, ...)
  local ok, err = pcall(on[event], ...)
  if not ok then ns.lastError = tostring(err) end
end)
for event in pairs(on) do pcall(f.RegisterEvent, f, event) end

local wait, stockWait = 0, 0
f:SetScript('OnUpdate', function(_, dt)
  if scan then
    local ok, err = pcall(scanTick)
    if not ok then ns.lastError = tostring(err); scan = nil; ns.ScanFinished(nil, 0, 0, 'The price scan stopped with an error.') end
  end
  if askOwned then
    local ok, err = pcall(soldTick)
    if not ok then ns.lastError = tostring(err); ownedReady() end
  end
  wait = wait + dt
  if wait < 0.5 then return end
  wait = 0
  local now = GetTime()
  while posts[1] and (complete(posts[1]) and now - posts[1].last > 2 or now - posts[1].last > 20) do finishPost(1) end
  for i = #buys, 1, -1 do if now - buys[i].at > 60 then table.remove(buys, i) end end
  for i = #cancels, 1, -1 do if now - cancels[i].at > 600 then table.remove(cancels, i) end end
  if closing then
    if now - closing > 2 then closing = nil; settle(true) end
  elseif #takes > 0 then settle(false) end
  stockWait = stockWait + 1
  saveGold()
  if stockWait >= 2 and next(stale) and not leaving then -- at most once a second
    stockWait = 0
    local ok, err = pcall(refreshStock)
    if not ok then wipe(stale); ns.lastError = tostring(err) end
  end
end)
