-- An "Export" button beside the mailbox and the auction house, and the boxes for copying text out and pasting the
-- watched list in. At the auction house Export scans the prices first, and "Scan prices" gives the prices alone.
local ADDON, ns = ...
local buttons, copy, paste, afterScan = {}, nil, nil, nil

-- again: what to do after a new watched list is pasted from this window; without it the window has no button for that.
local function showCopy(result, label, copied, again)
  if not copy then
    copy = CreateFrame('Frame', 'WoWFAuctionLogCopy', UIParent, 'BasicFrameTemplateWithInset')
    copy:SetSize(420, 150)
    copy:SetPoint('CENTER')
    copy:SetFrameStrata('DIALOG')
    copy:EnableMouse(true)
    copy.label = copy:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight')
    copy.label:SetPoint('TOPLEFT', 16, -34)
    copy.label:SetWidth(388)
    copy.label:SetJustifyH('LEFT')
    local box = CreateFrame('EditBox', nil, copy, 'InputBoxTemplate')
    box:SetSize(380, 24)
    box:SetPoint('TOPLEFT', 22, -82)
    box:SetAutoFocus(false)
    box:SetMaxLetters(0)
    if box.SetMaxBytes then box:SetMaxBytes(0) end
    box:SetScript('OnEscapePressed', function() copy:Hide() end)
    box:SetScript('OnTextChanged', function(self, byPlayer) -- typing must not damage the text
      if byPlayer then self:SetText(copy.result); self:HighlightText() end
    end)
    box:SetScript('OnKeyUp', function(_, key) -- close after Ctrl+C; the copy itself has happened by then
      if key == 'C' and IsControlKeyDown() then copy:Hide(); copy.copied() end
    end)
    copy.box = box
    copy.list = CreateFrame('Button', nil, copy, 'UIPanelButtonTemplate')
    copy.list:SetSize(170, 22)
    copy.list:SetPoint('BOTTOMRIGHT', -14, 12)
    copy.list:SetText('Paste new watched list')
    copy.list:SetScript('OnClick', function() copy:Hide(); ns.OpenPaste(copy.again) end)
  end
  copy.result, copy.copied, copy.again = result, copied, again
  copy.label:SetText(label)
  if again then copy.list:Show() else copy.list:Hide() end
  copy.box:SetText(result)
  copy:Show()
  copy.box:SetFocus()
  copy.box:HighlightText()
end

local function openLog(everything)
  local result, n, upTo = ns.LogText(everything)
  if not result then return print('WoWF Auction Log: nothing recorded yet.') end
  showCopy(result, ('%d log entries and what your characters have and sold. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.'):format(n), function()
    ns.LogCopied(upTo)
    ns.LogChanged()
    print('WoWF Auction Log: copied. Now press Ctrl+V on the page.')
  end)
end

function ns.OpenLog(everything) ns.WithSold(function() openLog(everything) end) end

-- Runs fn(answers, total, problem) after a price scan, or at once where none is possible. False: a scan is running already.
local function scanFirst(fn)
  if ns.ScanProgress() then return false end
  if not ns.atAuction then return fn(0, 0) end
  afterScan = fn
  if not ns.StartScan() then afterScan = nil; fn(0, 0) end
end
-- One text with everything: prices of the open auction house, the log, stock, auctions and gold of every character.
function ns.OpenFull(everything)
  scanFirst(function(answers, total, problem)
    ns.WithSold(function()
      local result, n, copied = ns.FullText(everything)
      if not result then return print('WoWF Auction Log: nothing recorded yet.') end
      local prices = total > 0 and ('prices of %d of %d items'):format(answers, total) or ns.atAuction and 'no prices' or 'no new prices (only at the auction house)'
      showCopy(result, ('%s%d log entries, stock, auctions and gold, %s. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.%s'):format(problem and '|cffff6666' .. problem .. '|r ' or '', n, prices,
        ns.atAuction and not ns.db.watched and ' For the prices of watched items, paste the watched list from the page once.' or ''), function()
        copied()
        ns.LogChanged()
        print('WoWF Auction Log: copied. Now press Ctrl+V on the page.')
      end, ns.atAuction and ns.OpenFull or nil)
    end)
  end)
end

---------------------------------------------------------------- price scan
-- after: what to do once the list is saved, the full export unless told otherwise.
function ns.OpenPaste(after)
  if not paste then
    paste = CreateFrame('Frame', 'WoWFAuctionLogPaste', UIParent, 'BasicFrameTemplateWithInset')
    paste:SetSize(420, 170)
    paste:SetPoint('CENTER')
    paste:SetFrameStrata('DIALOG')
    paste:EnableMouse(true)
    local label = paste:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight')
    label:SetPoint('TOPLEFT', 16, -34)
    label:SetWidth(388)
    label:SetJustifyH('LEFT')
    label:SetText('On the WoWF Auctioneer page press "Copy watched list", then press Ctrl+V here. The list is remembered.\nEnter without a list scans only what you have on auction.')
    paste.message = paste:CreateFontString(nil, 'OVERLAY', 'GameFontRedSmall')
    paste.message:SetPoint('TOPLEFT', 16, -132)
    paste.message:SetWidth(388)
    paste.message:SetJustifyH('LEFT')
    local box = CreateFrame('EditBox', nil, paste, 'InputBoxTemplate')
    box:SetSize(380, 24)
    box:SetPoint('TOPLEFT', 22, -100)
    box:SetAutoFocus(false)
    box:SetMaxLetters(0)
    if box.SetMaxBytes then box:SetMaxBytes(0) end
    local function take(entered)
      local text = box:GetText() or ''
      if text == '' then
        if entered then paste:Hide(); paste.after() end
        return
      end
      if not entered and not text:match('END%d+%s*$') then return end -- still arriving
      local n, err = ns.SetWatched(text)
      if not n then return paste.message:SetText(err) end
      paste:Hide()
      ns.ScanChanged()
      print(('WoWF Auction Log: %d watched items saved.'):format(n))
      paste.after()
    end
    box:SetScript('OnEscapePressed', function() paste:Hide() end)
    box:SetScript('OnEnterPressed', function() take(true) end)
    box:SetScript('OnTextChanged', function(_, byPlayer) if byPlayer then paste.message:SetText(''); take(false) end end)
    paste.box = box
  end
  paste.after = after or function() ns.OpenFull() end
  paste.message:SetText('')
  paste.box:SetText('')
  paste:Show()
  paste.box:SetFocus()
end

local function scanAnyway() ns.Scan(true) end
function ns.Scan(withoutList)
  if ns.ScanProgress() then return end
  if not (ns.db.watched or withoutList) then return ns.OpenPaste(scanAnyway) end
  if not ns.atAuction then return print('WoWF Auction Log: open the auction house first.') end
  if ns.StartScan() == false then print('WoWF Auction Log: nothing to scan. You have nothing on auction and no watched list yet.') end
end
function ns.ScanFinished(text, answers, total, problem)
  ns.ScanChanged()
  local fn = afterScan
  afterScan = nil
  if fn then return fn(answers, total, not text and (problem or 'No prices came back.') or problem) end
  if not text then return print('WoWF Auction Log: ' .. (problem or 'No prices came back.') .. ' Type /wfc scan to try again.') end
  showCopy(text, ('%sPrices of %d of %d items. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.'):format(problem and problem .. ' ' or '', answers, total), function()
    for _, scan in pairs(ns.db.scans) do if scan.text == text then scan.copied = true end end -- the next Export need not carry them again
    print('WoWF Auction Log: prices copied. Now press Ctrl+V on the page.')
  end, scanAnyway)
end
function ns.ScanChanged()
  local done, total = ns.ScanProgress()
  local busy = done and ('Scanning %d of %d'):format(done, total)
  for _, b in pairs(buttons) do
    b.export:SetText(busy or ('Export (%d new)'):format(ns.LogNew()))
    if b.scan then b.scan:SetText(busy or 'Scan prices') end
  end
end

---------------------------------------------------------------- work list from the page
-- Shown only: nothing here buys, posts or cancels. The list is made by the WoWF Auctioneer page. It gets here by hand:
-- Copy work list on the page, then Ctrl+V in the box at the bottom of the panel (kept in the saved variables). A data
-- link, a program outside the game that writes the list to Inbox.lua, can deliver it instead on every /reload; that is
-- optional, and the addon cannot fetch anything itself. The newer of the two is shown.
local work, workButtons = nil, {}
local HOW = 'This list is not made in game. It comes from the WoWF Auctioneer page: there press More, Copy work list, then press Ctrl+V in the box below. A data link on this computer can deliver it on /reload instead; that is optional. Clicking a row only searches the auction house for it.'
local NO_LIST = '|cffff6666No list yet.|r On the WoWF Auctioneer page press More, then Copy work list. Then click the box below and press Ctrl+V.'
local COLORS = { Buy = '4da3ff', Reprice = 'ffb84d', List = '59d98c', Collect = '59d98c', Stop = 'ff6666' }
local STALE = 3600 -- seconds after which the list is called old
local W, H, FONT = 780, 720, 16 -- the panel's size, and the size of the letters in its rows
local function sized(text, size)
  local file, _, flags = text:GetFont()
  if file then text:SetFont(file, size, flags) end
  return text
end

local function coin(c)
  if type(c) ~= 'number' then return '?' end
  c = math.floor(c + 0.5)
  local gold, silver, copper = math.floor(c / 10000), math.floor(c / 100) % 100, c % 100
  if gold > 0 then return ('%dg %ds %dc'):format(gold, silver, copper) elseif silver > 0 then return ('%ds %dc'):format(silver, copper) end
  return ('%dc'):format(copper)
end
local function house(h) return type(h) == 'string' and (h:sub(1, 1):upper() .. h:sub(2) .. ' AH') or 'the auction house' end
local function ago(t)
  local d = math.max(0, GetServerTime() - t)
  if d < 90 then return 'just now' elseif d < 5400 then return ('%d min ago'):format(math.floor(d / 60)) end
  return ('%.1f hours ago'):format(d / 3600)
end
local function length(r) return type(r.hours) == 'number' and (', %dh'):format(r.hours) or '' end

-- The list delivered through Inbox.lua or the pasted one, whichever was made later.
local function workBox()
  local function good(x) return type(x) == 'table' and type(x.lists) == 'table' and type(x.made) == 'number' and x end
  local link, pasted = good(WoWFItemCheckerInbox), good(ns.db and ns.db.work)
  if pasted and (not link or pasted.made > link.made) then return pasted, 'paste' end
  if link then return link, 'link' end
end
-- The lists of this character's profile, or all of them if the page does not know the character.
function ns.WorkLists()
  local box, source = workBox()
  if not box then return end
  local me, mine = UnitName('player'), {}
  for _, l in ipairs(box.lists) do
    for _, c in ipairs(type(l.chars) == 'table' and l.chars or {}) do if c == me then mine[#mine + 1] = l break end end
  end
  return #mine > 0 and mine or box.lists, box.made, source
end
function ns.WorkCount()
  local n = 0
  for _, l in ipairs(ns.WorkLists() or {}) do n = n + #(type(l.rows) == 'table' and l.rows or {}) end
  return n
end

local function workLabel() return ns.WorkLists() and ('Work list (%d)'):format(ns.WorkCount()) or 'Work list (empty)' end

-- The list as text, pasted from the page:
-- WFW1;<made>;L~<profile>~<buy house>~<sell house>~<characters>~<house=time of its prices,...>;<row>;...;END<count>
-- row: <action>~<id>~<number>~<buy house>~<lowest there>~<buy up to>~<sell house>~<yours>~<lowest>~<list at>~<profit each>~<cost>~<hours>~<name>~<note>
local function split(s, sep)
  local out = {}
  for part in (s .. sep):gmatch('(.-)' .. sep) do out[#out + 1] = part end
  return out
end
local function word(s) return s ~= '' and s or nil end
function ns.SetWork(text)
  local made, body, count = (text or ''):gsub('[\r\n]', ''):match('^%s*WFW1;(%d+);(.*);END(%d+)%s*$')
  if not made then return nil, 'That is not a work list. On the page press More, then Copy work list.' end
  local entries, lists, rows = split(body, ';'), {}, 0
  if #entries ~= tonumber(count) then return nil, 'The list is cut short. Copy it again on the page.' end
  for _, e in ipairs(entries) do
    local f = split(e, '~')
    if f[1] == 'L' then
      local at = {}
      for h, t in (f[6] or ''):gmatch('(%a+)=(%d+)') do at[h] = tonumber(t) end
      lists[#lists + 1] = { profile = f[2] or '', buy = word(f[3] or ''), sell = word(f[4] or ''), chars = split(f[5] or '', ','), pricesAt = at, rows = {} }
    elseif COLORS[f[1]] and #f >= 15 and lists[#lists] then
      local n = tonumber
      table.insert(lists[#lists].rows, { action = f[1], id = n(f[2]), qty = n(f[3]), buyHouse = word(f[4]), buyNow = n(f[5]), buyMax = n(f[6]), sellHouse = word(f[7]),
        yours = n(f[8]), lowest = n(f[9]), sellAt = n(f[10]), each = n(f[11]), cost = n(f[12]), hours = n(f[13]), name = f[14], note = word(f[15]) })
      rows = rows + 1
    else return nil, 'The list is damaged. Copy it again on the page.' end
  end
  ns.db.work = { v = 1, made = tonumber(made), lists = lists }
  return rows
end

local function describe(r)
  local a, lines = r.action, {}
  if a == 'Buy' then
    lines[1] = ('Buy on %s up to %s (lowest now %s)'):format(house(r.buyHouse), coin(r.buyMax), coin(r.buyNow))
    lines[2] = ('Relist on %s at %s%s'):format(house(r.sellHouse), coin(r.sellAt), length(r))
    lines[3] = ('Up to %d, about %s profit each. %s'):format(r.qty or 1, coin(r.each), r.note or '')
  elseif a == 'Reprice' then
    lines[1] = ('%d on %s at %s, lowest is %s'):format(r.qty or 1, house(r.sellHouse), coin(r.yours), coin(r.lowest))
    lines[2] = ('Cancel and relist on %s at %s%s'):format(house(r.sellHouse), coin(r.sellAt), length(r))
    lines[3] = ('Still %s profit each, cancelling costs %s'):format(coin(r.each), coin(r.cost))
  elseif a == 'List' then
    lines[1] = ('%d in your bags'):format(r.qty or 1)
    lines[2] = ('List on %s at %s%s, about %s profit each'):format(house(r.sellHouse), coin(r.sellAt), length(r), coin(r.each))
  elseif a == 'Collect' then
    lines[1] = ('%d ran out on %s'):format(r.qty or 1, house(r.sellHouse))
    lines[2] = 'Collect the mail, then Export again: the page prices the relist from that.'
  else
    lines[1] = ('%d on %s%s'):format(r.qty or 1, house(r.sellHouse), r.yours and (' at ' .. coin(r.yours)) or '')
    lines[2] = r.note or 'Buy no more.'
  end
  return ('|cff%s%s|r  %s'):format(COLORS[a] or 'ffffff', tostring(a), tostring(r.name)), table.concat(lines, '\n')
end

-- One search per click, in the auction house's own search box.
local function searchFor(name)
  local bar = AuctionHouseFrame and AuctionHouseFrame:IsShown() and AuctionHouseFrame.SearchBar
  if not (bar and bar.SearchBox and bar.StartSearch) then return print('WoWF Auction Log: open the auction house to search for ' .. name .. '.') end
  if not pcall(function() bar.SearchBox:SetText(name); bar:StartSearch() end) then print('WoWF Auction Log: search for ' .. name .. ' yourself.') end
end

local function workRow(i)
  local row = work.rows[i]
  if row then return row end
  row = CreateFrame('Button', nil, work.content)
  row.text = sized(row:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight'), FONT)
  row.text:SetPoint('TOPLEFT', 6, -8)
  row.text:SetWidth(W - 80)
  row.text:SetJustifyH('LEFT')
  row.text:SetSpacing(4)
  row:SetHighlightTexture('Interface\\QuestFrame\\UI-QuestTitleHighlight', 'ADD')
  row:SetScript('OnClick', function(self) if self.item then searchFor(self.item) end end)
  work.rows[i] = row
  return row
end

local function fillWork()
  for _, row in ipairs(work.rows) do row:Hide() end
  local lists, made, source = ns.WorkLists()
  if not lists then
    work.status:SetText(NO_LIST)
    work.content:SetHeight(10)
    return
  end
  local times = {}
  for h, t in pairs(type(lists[1].pricesAt) == 'table' and lists[1].pricesAt or {}) do times[#times + 1] = ('%s %s'):format(tostring(h), date('%H:%M', t)) end
  table.sort(times)
  local status = ('%s %s. Prices: %s.'):format(source == 'paste' and 'Pasted from the page' or 'Delivered by the data link', ago(made), #times > 0 and table.concat(times, ', ') or 'time unknown')
  if GetServerTime() - made > STALE then
    status = '|cffff6666' .. status .. (source == 'paste' and ' This is old, and prices move. Copy it from the page again.|r' or ' This is old, and prices move. Copy it from the page, or check the data link and /reload.|r')
  end
  work.status:SetText(status)
  local y, n = 0, 0
  local function add(text, item)
    n = n + 1
    local row = workRow(n)
    row.item = item
    row.text:SetText(text)
    local h = row.text:GetStringHeight() + 16
    row:ClearAllPoints()
    row:SetPoint('TOPLEFT', 0, -y)
    row:SetSize(W - 64, h)
    row:Show()
    y = y + h
  end
  for _, l in ipairs(lists) do
    local rows = type(l.rows) == 'table' and l.rows or {}
    if #lists > 1 then add(('|cffffd100%s|r'):format(tostring(l.profile))) end
    if #rows == 0 then add('Nothing to do right now.') end
    for _, r in ipairs(rows) do
      local title, body = describe(r)
      add(title .. '\n' .. body, r.name)
    end
  end
  work.content:SetHeight(math.max(10, y))
end

function ns.OpenWork()
  if not work then
    work = CreateFrame('Frame', 'WoWFAuctionLogWork', UIParent, 'BasicFrameTemplateWithInset')
    work:SetSize(W, H)
    work:SetClampedToScreen(true)
    work:SetPoint('CENTER')
    work:SetFrameStrata('DIALOG')
    work:EnableMouse(true)
    work:SetMovable(true)
    work:RegisterForDrag('LeftButton')
    work:SetScript('OnDragStart', work.StartMoving)
    work:SetScript('OnDragStop', work.StopMovingOrSizing)
    local title = work:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight')
    title:SetPoint('TOP', 0, -5)
    title:SetText('WoWF Auction Log: work list from the page')
    work.link = sized(work:CreateFontString(nil, 'OVERLAY', 'GameFontNormal'), FONT - 2)
    work.link:SetPoint('TOPLEFT', 16, -34)
    work.link:SetWidth(W - 32)
    work.link:SetJustifyH('LEFT')
    work.link:SetText(HOW)
    work.status = sized(work:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight'), FONT - 1)
    work.status:SetPoint('TOPLEFT', work.link, 'BOTTOMLEFT', 0, -10)
    work.status:SetWidth(W - 32)
    work.status:SetJustifyH('LEFT')
    local scroll = CreateFrame('ScrollFrame', nil, work, 'UIPanelScrollFrameTemplate')
    scroll:SetPoint('TOPLEFT', work.status, 'BOTTOMLEFT', 0, -10)
    scroll:SetPoint('BOTTOMRIGHT', -36, 74)
    work.content = CreateFrame('Frame', nil, scroll)
    work.content:SetSize(W - 64, 10)
    scroll:SetScrollChild(work.content)
    work.rows = {}
    work.message = sized(work:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight'), FONT - 2)
    work.message:SetPoint('BOTTOMLEFT', 18, 46)
    work.message:SetWidth(W - 36)
    work.message:SetJustifyH('LEFT')
    local box = CreateFrame('EditBox', nil, work, 'InputBoxTemplate')
    box:SetSize(W - 52, 24)
    box:SetPoint('BOTTOMLEFT', 24, 16)
    box:SetAutoFocus(false)
    box:SetMaxLetters(0)
    if box.SetMaxBytes then box:SetMaxBytes(0) end
    box:SetScript('OnEscapePressed', function() box:ClearFocus() end)
    box:SetScript('OnTextChanged', function(_, byPlayer)
      if not byPlayer then return end
      local text = box:GetText() or ''
      if text == '' then return work.message:SetText(work.hint) end
      if not text:match('END%d+%s*$') then return end -- still arriving
      local n, err = ns.SetWork(text)
      box:SetText('')
      if not n then return work.message:SetText('|cffff6666' .. err .. '|r') end
      box:ClearFocus()
      work.message:SetText(('Pasted: %d rows.'):format(n))
      fillWork()
      for _, b in pairs(workButtons) do b:SetText(workLabel()) end
    end)
    work.hint = 'Paste here: click the box, then Ctrl+V (after Copy work list on the page).'
    work.message:SetText(work.hint)
  end
  fillWork()
  work:Show()
end

ns.LogChanged = ns.ScanChanged

function ns.ShowButton(parent)
  if not parent then return end
  if not buttons[parent] then
    local b = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
    b:SetSize(140, 22)
    b:SetPoint('TOPLEFT', parent, 'TOPRIGHT', 4, -4)
    b:SetScript('OnClick', function() ns.OpenFull() end)
    buttons[parent] = { export = b }
    local last = b
    if parent == AuctionHouseFrame then
      last = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
      last:SetSize(140, 22)
      last:SetPoint('TOPLEFT', b, 'BOTTOMLEFT', 0, -4)
      last:SetScript('OnClick', function() ns.Scan() end)
      buttons[parent].scan = last
    end
    local s = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
    s:SetSize(140, 22)
    s:SetPoint('TOPLEFT', last, 'BOTTOMLEFT', 0, -4)
    s:SetText('Export to file')
    s:SetScript('OnClick', function() ns.Export() end)
    local w = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
    w:SetSize(140, 22)
    w:SetPoint('TOPLEFT', s, 'BOTTOMLEFT', 0, -4)
    w:SetText(workLabel())
    w:SetScript('OnClick', function() ns.OpenWork() end)
    workButtons[parent] = w
  end
  ns.LogChanged()
end

-- Export to file: the game writes the saved variables, with the texts from ns.SaveOut, to disk on a reload. An addon may
-- not reload from a button click, only from something typed, so the button puts /reload in the chat box and Enter does
-- the rest; /wfc export reloads at once. The addon only writes the file. Getting it to the page is up to whoever
-- reads it; without such a program, use Export. At the auction house the button scans the prices first.
function ns.Export(typed)
  if ns.ScanProgress() then return print('WoWF Auction Log: wait for the price scan to finish, then export.') end
  if typed then return ReloadUI() end
  scanFirst(function(_, _, problem) ns.WithSold(function()
    if problem then print('WoWF Auction Log: ' .. problem .. ' The export has the prices that did come back.') end
    local open = ChatFrameUtil and ChatFrameUtil.OpenChat or ChatFrame_OpenChat
    if open and pcall(open, '/reload') then print('WoWF Auction Log: press Enter to reload. The game then writes the export to the saved variables file.')
    else print('WoWF Auction Log: type /reload. The game then writes the export to the saved variables file.') end
  end) end)
end

SLASH_WOWFITEMCHECKER1 = '/wfc'
SlashCmdList.WOWFITEMCHECKER = function(msg)
  msg = (msg or ''):lower():match('^%s*(.-)%s*$')
  if msg == 'all' then ns.OpenFull(true)
  elseif msg == 'log' then ns.OpenLog()
  elseif msg == 'scan' then ns.Scan()
  elseif msg == 'list' then ns.OpenPaste()
  elseif msg == 'export' then ns.Export(true)
  elseif msg == 'work' then ns.OpenWork()
  elseif msg == 'info' then
    print(('WoWF Auction Log: %d entries recorded since %s, %d not copied yet. Last error: %s'):format(#ns.db.log, date('%Y-%m-%d %H:%M', ns.db.logStart), ns.LogNew(), tostring(ns.lastError)))
  else ns.OpenFull() end
end
