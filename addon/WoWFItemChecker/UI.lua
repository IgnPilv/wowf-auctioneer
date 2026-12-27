-- The buttons beside the auction house: Scan prices, Export to clipboard and Export to file. The mailbox has the two
-- exports. Prices are scanned only when the player asks for it, never as part of an export. Also the box for copying text
-- out, and the one for pasting the watched list in.
local ADDON, ns = ...
local buttons, copy, paste = {}, nil, nil

-- list: true shows a button for pasting a new watched list.
local function showCopy(result, label, copied, list)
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
    copy.list:SetScript('OnClick', function() copy:Hide(); ns.OpenPaste() end)
  end
  copy.result, copy.copied = result, copied
  if list then copy.list:Show() else copy.list:Hide() end
  copy.label:SetText(label)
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
    print('WoWF Auction Log: copied. Now press Ctrl+V on the page.')
  end)
end

function ns.OpenLog(everything) ns.WithSold(function() openLog(everything) end) end

local function busy()
  if ns.ScanProgress() then print('WoWF Auction Log: wait for the price scan to finish, then export.') return true end
end
-- One text with everything: the log, stock, auctions and gold of every character, and prices scanned before but not copied yet.
function ns.OpenFull(everything)
  if busy() then return end
  ns.WithSold(function()
    local result, n, copied = ns.FullText(everything)
    if not result then return print('WoWF Auction Log: nothing recorded yet.') end
    showCopy(result, ('%d log entries, stock, auctions and gold%s. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.'):format(n, result:find('WFP1;', 1, true) and ', and the prices of your last scan' or ''), function()
      copied()
      print('WoWF Auction Log: copied. Now press Ctrl+V on the page.')
    end)
  end)
end

---------------------------------------------------------------- price scan
-- The watched items, whose prices the scan looks up: pasted from the page, or delivered in Inbox.lua by a program outside
-- the game, which is optional. The newer of the two counts.
function ns.Watched()
  local link, all, mine = WoWFItemCheckerInbox, {}, nil
  if type(link) == 'table' and type(link.lists) == 'table' and (tonumber(link.made) or 0) >= (ns.db.watchedAt or 0) then
    local me = UnitName('player')
    for _, l in ipairs(link.lists) do
      if type(l.watched) == 'table' then
        for _, w in ipairs(l.watched) do all[#all + 1] = w end
        for _, c in ipairs(type(l.chars) == 'table' and l.chars or {}) do if c == me then mine = l.watched end end
      end
    end
  end
  local list = mine or #all > 0 and all or ns.db.watched
  return list or {}
end
-- after: what to do once the list is saved. Only a press on Scan prices without a list goes on to a scan.
function ns.OpenPaste(after)
  if not paste then
    paste = CreateFrame('Frame', 'WoWFAuctionLogPaste', UIParent, 'BasicFrameTemplateWithInset')
    paste:SetSize(420, 170)
    paste:SetPoint('CENTER')
    paste:SetFrameStrata('DIALOG')
    paste:EnableMouse(true)
    paste.label = paste:CreateFontString(nil, 'OVERLAY', 'GameFontHighlight')
    paste.label:SetPoint('TOPLEFT', 16, -34)
    paste.label:SetWidth(388)
    paste.label:SetJustifyH('LEFT')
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
        if entered then paste:Hide(); if paste.after then paste.after() end end
        return
      end
      if not entered and not text:match('END%d+%s*$') then return end -- still arriving
      local n, err = ns.SetWatched(text)
      if not n then return paste.message:SetText(err) end
      paste:Hide()
      print(('WoWF Auction Log: %d watched items saved.'):format(n))
      if paste.after then paste.after() end
    end
    box:SetScript('OnEscapePressed', function() paste:Hide() end)
    box:SetScript('OnEnterPressed', function() take(true) end)
    box:SetScript('OnTextChanged', function(_, byPlayer) if byPlayer then paste.message:SetText(''); take(false) end end)
    paste.box = box
  end
  paste.after = after
  paste.label:SetText('On the WoWF Auctioneer page press "Paste log", then "Copy watched list", then press Ctrl+V here. The list is remembered.' .. (after and '\nEnter without a list scans only what you have on auction.' or ''))
  paste.message:SetText('')
  paste.box:SetText('')
  paste:Show()
  paste.box:SetFocus()
end

function ns.Scan(withoutList)
  if ns.ScanProgress() then return end
  if not ns.atAuction then return print('WoWF Auction Log: open the auction house first.') end
  if #ns.Watched() == 0 and not withoutList then return ns.OpenPaste(function() ns.Scan(true) end) end
  if ns.StartScan() == false then print('WoWF Auction Log: nothing to scan. You have nothing on auction and no watched list yet.') end
end
function ns.ScanFinished(text, answers, total, problem)
  ns.ScanChanged()
  if not text then return print('WoWF Auction Log: ' .. (problem or 'No prices came back.') .. ' Type /wfc scan to try again.') end
  showCopy(text, ('%sPrices of %d of %d items. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.'):format(problem and problem .. ' ' or '', answers, total), function()
    for _, scan in pairs(ns.db.scans) do if scan.text == text then scan.copied = true end end -- the next Export need not carry them again
    print('WoWF Auction Log: prices copied. Now press Ctrl+V on the page.')
  end, true)
end
function ns.ScanChanged()
  local done, total = ns.ScanProgress()
  for _, b in pairs(buttons) do b:SetText(done and ('Scanning %d of %d'):format(done, total) or 'Scan prices') end
end

local placed = {}
function ns.ShowButton(parent)
  if not parent or placed[parent] then return end
  placed[parent] = true
  local last
  local function button(text, click)
    local b = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
    b:SetSize(150, 22)
    if last then b:SetPoint('TOPLEFT', last, 'BOTTOMLEFT', 0, -4) else b:SetPoint('TOPLEFT', parent, 'TOPRIGHT', 4, -4) end
    b:SetText(text)
    b:SetScript('OnClick', click)
    last = b
    return b
  end
  if parent == AuctionHouseFrame then buttons[parent] = button('Scan prices', function() ns.Scan() end) end
  button('Export to clipboard', function() ns.OpenFull() end)
  button('Export to file', function() ns.Export() end)
end

-- Export to file: the game writes the saved variables, with the texts from ns.SaveOut, to disk on a reload. An addon may
-- not reload from a button click, only from something typed, so the button puts /reload in the chat box and Enter does
-- the rest; /wfc export reloads at once. The addon only writes the file. Getting it to the page is up to whoever
-- reads it; without such a program, use Export to clipboard.
function ns.Export(typed)
  if busy() then return end
  if typed then return ReloadUI() end
  ns.WithSold(function()
    local open = ChatFrameUtil and ChatFrameUtil.OpenChat or ChatFrame_OpenChat
    if open and pcall(open, '/reload') then print('WoWF Auction Log: press Enter to reload. The game then writes the export to the saved variables file.')
    else print('WoWF Auction Log: type /reload. The game then writes the export to the saved variables file.') end
  end)
end

SLASH_WOWFITEMCHECKER1 = '/wfc'
SlashCmdList.WOWFITEMCHECKER = function(msg)
  msg = (msg or ''):lower():match('^%s*(.-)%s*$')
  if msg == 'all' then ns.OpenFull(true)
  elseif msg == 'log' then ns.OpenLog()
  elseif msg == 'scan' then ns.Scan()
  elseif msg == 'list' then ns.OpenPaste()
  elseif msg == 'export' then ns.Export(true)
  elseif msg == 'info' then
    print(('WoWF Auction Log: %d entries recorded since %s, %d not copied yet. Last error: %s'):format(#ns.db.log, date('%Y-%m-%d %H:%M', ns.db.logStart), ns.LogNew(), tostring(ns.lastError)))
  else ns.OpenFull() end
end
