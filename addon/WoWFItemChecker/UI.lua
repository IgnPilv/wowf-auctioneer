-- A "Copy log" button beside the mailbox and the auction house, and the box the text is copied from.
local ADDON, ns = ...
local buttons, copy = {}, nil

local function showCopy(result, label, copied)
  if not copy then
    copy = CreateFrame('Frame', 'WoWFAuctionLogCopy', UIParent, 'BasicFrameTemplateWithInset')
    copy:SetSize(420, 130)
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
  end
  copy.result, copy.copied = result, copied
  copy.label:SetText(label)
  copy.box:SetText(result)
  copy:Show()
  copy.box:SetFocus()
  copy.box:HighlightText()
end

function ns.OpenLog(everything)
  local result, n, upTo = ns.LogText(everything)
  if not result then return print('WoWF Auction Log: nothing recorded yet.') end
  showCopy(result, ('%d log entries and what your characters have. Press Ctrl+C now, then Ctrl+V anywhere on the WoWF Auctioneer page.'):format(n), function()
    ns.LogCopied(upTo)
    ns.LogChanged()
    print('WoWF Auction Log: copied. Now press Ctrl+V on the page.')
  end)
end

function ns.LogChanged()
  for _, b in pairs(buttons) do b:SetText(('Copy log (%d new)'):format(ns.LogNew())) end
end

function ns.ShowButton(parent)
  if not parent then return end
  if not buttons[parent] then
    local b = CreateFrame('Button', nil, parent, 'UIPanelButtonTemplate')
    b:SetSize(140, 22)
    b:SetPoint('TOPLEFT', parent, 'TOPRIGHT', 4, -4)
    b:SetScript('OnClick', function() ns.OpenLog() end)
    buttons[parent] = b
  end
  ns.LogChanged()
end

SLASH_WOWFITEMCHECKER1 = '/wfc'
SlashCmdList.WOWFITEMCHECKER = function(msg)
  msg = (msg or ''):lower():match('^%s*(.-)%s*$')
  if msg == 'all' then ns.OpenLog(true)
  elseif msg == 'info' then
    print(('WoWF Auction Log: %d entries recorded since %s, %d not copied yet. Last error: %s'):format(#ns.db.log, date('%Y-%m-%d %H:%M', ns.db.logStart), ns.LogNew(), tostring(ns.lastError)))
  else ns.OpenLog() end
end
