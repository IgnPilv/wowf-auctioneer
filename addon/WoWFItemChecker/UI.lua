-- A "Copy log" button beside the mailbox and the auction house, "Scan prices" under it at the auction house, and the
-- boxes for copying text out and pasting the watched list in.
local ADDON, ns = ...
local buttons, copy, paste, scanButton = {}, nil, nil, nil

local function showCopy(result, label, copied, isScan)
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
  copy.label:SetText(label)
  if isScan then copy.list:Show() else copy.list:Hide() end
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

---------------------------------------------------------------- price scan
function ns.OpenPaste()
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
        if entered then paste:Hide(); ns.Scan(true) end
        return
      end
      if not entered and not text:match('END%d+%s*$') then return end -- still arriving
      local n, err = ns.SetWatched(text)
      if not n then return paste.message:SetText(err) end
      paste:Hide()
      ns.ScanChanged()
      print(('WoWF Auction Log: %d watched items saved.'):format(n))
      ns.Scan(true)
    end
    box:SetScript('OnEscapePressed', function() paste:Hide() end)
    box:SetScript('OnEnterPressed', function() take(true) end)
    box:SetScript('OnTextChanged', function(_, byPlayer) if byPlayer then paste.message:SetText(''); take(false) end end)
    paste.box = box
  end
  paste.message:SetText('')
  paste.box:SetText('')
  paste:Show()
  paste.box:SetFocus()
end

function ns.Scan(withoutList)
  if ns.ScanProgress() then return end
  if not (ns.db.watched or withoutList) then return ns.OpenPaste() end
  if not ns.atAuction then return print('WoWF Auction Log: open the auction house, then press Scan prices.') end
  if ns.StartScan() == false then print('WoWF Auction Log: nothing to scan. You have nothing on auction and no watched list yet.') end
end
function ns.ScanFinished(text, answers, total, problem)
  ns.ScanChanged()
  if not text then return print('WoWF Auction Log: ' .. (problem or 'No prices came back.') .. ' Press Scan prices to try again.') end
  showCopy(text, ('%sPrices of %d of %d items. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.'):format(problem and problem .. ' ' or '', answers, total), function()
    print('WoWF Auction Log: prices copied. Now press Ctrl+V on the page.')
  end, true)
end
function ns.ScanChanged()
  if not scanButton then return end
  local done, total = ns.ScanProgress()
  scanButton:SetText(done and ('Scanning %d of %d'):format(done, total) or ('Scan prices (%d)'):format(#ns.ScanItems()))
end

function ns.LogChanged()
  for _, b in pairs(buttons) do b:SetText(('Copy log (%d new)'):format(ns.LogNew())) end
  ns.ScanChanged()
end

function ns.ShowButton(parent)
  if not parent then return end
  if not buttons[parent] then
    local b = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
    b:SetSize(140, 22)
    b:SetPoint('TOPLEFT', parent, 'TOPRIGHT', 4, -4)
    b:SetScript('OnClick', function() ns.OpenLog() end)
    buttons[parent] = b
    if parent == AuctionHouseFrame then
      scanButton = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
      scanButton:SetSize(140, 22)
      scanButton:SetPoint('TOPLEFT', b, 'BOTTOMLEFT', 0, -4)
      scanButton:SetScript('OnClick', function() ns.Scan() end)
    end
  end
  ns.LogChanged()
end

SLASH_WOWFITEMCHECKER1 = '/wfc'
SlashCmdList.WOWFITEMCHECKER = function(msg)
  msg = (msg or ''):lower():match('^%s*(.-)%s*$')
  if msg == 'all' then ns.OpenLog(true)
  elseif msg == 'scan' then ns.Scan()
  elseif msg == 'list' then ns.OpenPaste()
  elseif msg == 'info' then
    print(('WoWF Auction Log: %d entries recorded since %s, %d not copied yet. Last error: %s'):format(#ns.db.log, date('%Y-%m-%d %H:%M', ns.db.logStart), ns.LogNew(), tostring(ns.lastError)))
  else ns.OpenLog() end
end
