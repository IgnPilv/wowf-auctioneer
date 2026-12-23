-- WoWF Auction Log: writes down every purchase, listing and cancel at the auction house, and every sale, expiry and
-- purchase mail when it is collected, on every character of this account. It only listens to what the player does.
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
  if ns.LogChanged then ns.LogChanged() end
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
local function onCancel(auctionID)
  local c = { auction = auctionID, house = ns.logHouse, at = GetTime() }
  local ok, cost = pcall(AH.GetCancelCost, auctionID)
  c.cost = ok and cost or nil
  for _, a in ipairs(AH.GetOwnedAuctions() or {}) do
    if a.auctionID == auctionID then
      c.id, c.qty, c.price = a.itemKey and a.itemKey.itemID, a.quantity, a.buyoutAmount
      local _, name = linkInfo(a.itemLink)
      c.name = name
    end
  end
  cancels[#cancels + 1] = c
end
local function canceled(auctionID)
  local at
  for i, c in ipairs(cancels) do if c.auction == auctionID then at = i break end end
  if not at and #cancels == 1 then at = 1 end
  if not at then return end
  local c = table.remove(cancels, at)
  record('C', c.house or '', num(c.auction), num(c.id), num(c.qty), num(c.price), num(c.cost), clean(c.name or nameOf(c.id)))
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
  local m = { sig = table.concat({ tostring(subject), tostring(cash), tostring(items) }, '|'), money = cash or 0 }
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
local function sigCount(list, sig)
  local n = 0
  for _, m in pairs(list) do if m.sig == sig then n = n + 1 end end
  return n
end

local function commit(e)
  if e.done then return end
  e.done = true
  local m = e.mail
  if not (m and m.kind) then return end
  if m.kind == 'S' then
    if e.what == 'item' or m.money <= 0 then return end
    return record('S', num(m.arrived), num(m.count or 1), num(m.bid), num(m.buyout), num(m.deposit), num(m.cut), num(m.money), clean(m.name))
  end
  if e.what == 'money' then return end
  local sums, order = {}, {}
  for a, it in pairs(m.att) do
    if e.what == 'all' or a == e.slot then
      if not sums[it.id] then sums[it.id] = { n = 0, name = it.name }; order[#order + 1] = it.id end
      sums[it.id].n = sums[it.id].n + it.count
    end
  end
  for _, id in ipairs(order) do
    local s = sums[id]
    if m.kind == 'W' then record('W', num(m.arrived), num(id), num(s.n), num(m.count), num(m.bid), clean(s.name))
    else record(m.kind, num(m.arrived), num(id), num(s.n), clean(s.name)) end
  end
end
-- Every take is queued, also of other mail, so that the game's answers can be matched to them in order.
local function onTake(what, index, slot)
  local m, before = readMail(index), inbox[index]
  if before and before.kind then -- the game may already have cleared the mail when this runs
    local empty = not (m and m.kind) or (before.kind == 'S' and m.money <= 0) or (slot and before.att[slot] and not m.att[slot])
    if empty then m = before end
  end
  takes[#takes + 1] = { what = what, slot = slot or 1, mail = m, at = GetTime(), before = m and sigCount(inbox, m.sig) or 0 }
end
local function answered(success)
  local e = table.remove(takes, 1)
  if e and success then commit(e) end
end
-- No answer came: the mail counts as collected only if it is no longer in the mailbox as it was.
local function settle(all)
  for i = #takes, 1, -1 do
    local e = takes[i]
    if all or GetTime() - e.at > 5 then
      table.remove(takes, i)
      if not e.done and e.mail and e.mail.kind and sigCount(inbox, e.mail.sig) < e.before then commit(e) end
    end
  end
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

---------------------------------------------------------------- the text for the page
-- WFA1;<time the log started>;<event>;...;<what each character has>;...;END<count>
function ns.LogText(everything)
  local db, out = ns.db, {}
  local from = not everything and db.copiedAt and db.copiedAt - OVERLAP or 0
  for _, line in ipairs(db.log) do
    local seq, t = line:match('^(%d+):[^:]+:(%d+):')
    if tonumber(t) >= from or tonumber(seq) > (db.copiedSeq or 0) then out[#out + 1] = line end
  end
  local events = #out
  if stale.bags then pcall(refreshStock) end
  stockLines(out)
  if #out == 0 then return end
  return ('WFA1;%s;%s;END%d'):format(num(db.logStart), table.concat(out, ';'), #out), events, db.seq
end
function ns.LogCopied(upTo) ns.db.copiedAt, ns.db.copiedSeq = GetServerTime(), upTo end
function ns.LogNew() return ns.db and ns.db.seq and ns.db.seq - (ns.db.copiedSeq or 0) or 0 end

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
  db.stock = db.stock or {}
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
  hook(nil, 'TakeInboxMoney', function(i) onTake('money', i) end)
  hook(nil, 'TakeInboxItem', function(i, a) onTake('item', i, a) end)
  hook(nil, 'AutoLootMailItem', function(i) onTake('all', i) end)
end
function on.PLAYER_ENTERING_WORLD() money = GetMoney(); stale.bags = true end
function on.BAG_UPDATE_DELAYED() stale.bags, stale.bank = true, bankOpen end
function on.BANKFRAME_OPENED() bankOpen, stale.bank = true, true end
function on.PLAYERBANKSLOTS_CHANGED() stale.bank = true end
function on.BANKFRAME_CLOSED() bankOpen, stale.bank = false, nil end
function on.PLAYER_MONEY()
  local now = GetMoney()
  local d = now - (money or now)
  money = now
  if d < 0 then return goldSpent(-d) end
  for _, e in ipairs(takes) do
    if not e.done and e.mail and e.mail.kind == 'S' and e.mail.money == d and e.what ~= 'item' then return commit(e) end
  end
end
function on.AUCTION_HOUSE_SHOW() ns.logHouse = detectHouse(); money = GetMoney(); if ns.ShowButton then ns.ShowButton(AuctionHouseFrame) end end
on.AUCTION_HOUSE_PURCHASE_COMPLETED = purchaseCompleted
function on.COMMODITY_PRICE_UPDATED(_, total) if cp and not secret(total) then cp.total = total end end
on.COMMODITY_PURCHASE_SUCCEEDED = commodityBought
function on.COMMODITY_PURCHASE_FAILED() cp = nil end
on.AUCTION_HOUSE_AUCTION_CREATED = auctionCreated
on.AUCTION_CANCELED = canceled
function on.MAIL_SHOW() money = GetMoney(); wipe(takes); inbox = readInbox(); if ns.ShowButton then ns.ShowButton(MailFrame) end end
function on.MAIL_INBOX_UPDATE() inbox = readInbox(); stale.mail = true end
function on.MAIL_SUCCESS() answered(true) end
function on.MAIL_FAILED() answered(false) end
function on.MAIL_CLOSED()
  settle(true)
  stale.mail = nil -- the mailbox can no longer be read
end
function on.PLAYER_LOGOUT()
  while posts[1] do finishPost(1) end
  settle(true)
end
f:SetScript('OnEvent', function(_, event, ...)
  local ok, err = pcall(on[event], ...)
  if not ok then ns.lastError = tostring(err) end
end)
for event in pairs(on) do pcall(f.RegisterEvent, f, event) end

local wait, stockWait = 0, 0
f:SetScript('OnUpdate', function(_, dt)
  wait = wait + dt
  if wait < 0.5 then return end
  wait = 0
  local now = GetTime()
  while posts[1] and (complete(posts[1]) and now - posts[1].last > 2 or now - posts[1].last > 20) do finishPost(1) end
  for i = #buys, 1, -1 do if now - buys[i].at > 60 then table.remove(buys, i) end end
  for i = #cancels, 1, -1 do if now - cancels[i].at > 60 then table.remove(cancels, i) end end
  if #takes > 0 then settle(false) end
  stockWait = stockWait + 1
  if stockWait >= 2 and next(stale) then -- at most once a second
    stockWait = 0
    local ok, err = pcall(refreshStock)
    if not ok then wipe(stale); ns.lastError = tostring(err) end
  end
end)
