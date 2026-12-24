# Daily Outreach Tracking & Statistics Design

**Date:** 2026-12-09
**Target Files:** `outreach_lead_tracker.html` (primary UI, state, analytics); `crm_server.py` (no schema breaking changes needed)

---

## 1. Goal

Add fast, 1-click daily outreach logging to every lead row so the user can record **First Touch**, **Follow-up**, and **Loom Sent** actions with dates, automatically keep lead pipeline status and follow-up dates in sync, and view live **today** and **day-by-day** outreach statistics.

---

## 2. Data Model & Persistence

### 2.1 Lead Schema Extension
Each lead object gains an optional `outreachLog` array:

```json
"outreachLog": [
  {
    "id": "olog_1796683479314_a1b2",
    "type": "first_touch",
    "date": "2026-12-09",
    "createdAt": "2026-12-09T05:00:00.000Z"
  }
]
```

- **Valid `type` values:** `"first_touch"` | `"followup"` | `"loom"`
- **Date format:** Local `"YYYY-MM-DD"` (consistent with `getTodayISO()`).
- **Backward compatibility:** A `normalizeOutreachLog(raw)` helper validates/normalizes entries on load, JSON backup restore/merge, and CSV import. Existing leads without `outreachLog` resolve safely to `[]`.
- **Server & Safety Layers:** Because `outreachLog` is embedded directly inside each lead object, `crm_server.py`, `localStorage`, `IndexedDB`, `Undo (Ctrl+Z)`, `Trash`, `Snapshots`, and `JSON Backup/Restore/Merge` preserve all outreach history automatically.

### 2.2 CSV Export / Import Compatibility
- **CSV Export:** Appends an `Outreach Log` column serialized as compact readable tokens sorted chronologically, e.g. `first_touch@2026-12-09; followup@2026-12-12; loom@2026-12-14`.
- **CSV Import:** Parses the `Outreach Log` column if present (falling back cleanly to `[]` for legacy CSVs).

---

## 3. Interaction Rules & Smart Sync

### 3.1 Quick-Log Toggle (Today)
Each lead row exposes 3 compact quick-log buttons (`1st`, `FU`, `Loom`):
- **Not yet logged today:** Clicking logs a new entry with `date = getTodayISO()` and triggers Smart Status Sync.
- **Already logged today:** Clicking toggles today's matching entry off (removes today's entry of that `type` from `outreachLog`) to prevent accidental double-counts. Multiple same-day entries can still be added explicitly via the History Popover if needed.
- **Undo support:** Every log, toggle-off, custom-date add, or delete calls `pushUndo(...)` before mutating state so `Ctrl+Z` restores `outreachLog`, `status`, and `followupDate` atomically.
- **Lock guard:** All outreach actions call `guardUnlocked()` and are disabled when the CRM is locked.

### 3.2 Smart Status & Follow-up Date Sync
Triggered when logging a new entry for **today** (not when backdating historical entries or toggling off):
- **`first_touch`:**
  - If `lead.status === "Not contacted"`, set `lead.status = "Contacted first"`.
  - If `!lead.followupDate || lead.followupDate <= today`, set `lead.followupDate = addDaysISO(today, 3)`.
- **`followup`:**
  - If `lead.status` is `"Not contacted"`, `"Contacted first"`, or `"Follow up needed"`, set `lead.status = "Contacted second"`.
  - If `!lead.followupDate || lead.followupDate <= today`, set `lead.followupDate = addDaysISO(today, 3)`.
- **`loom`:**
  - If `lead.status` is not `"Closed"`, `"Met"`, or `"Dead"`, set `lead.status = "Loom sent"`.
  - If `!lead.followupDate || lead.followupDate <= today`, set `lead.followupDate = addDaysISO(today, 3)`.

---

## 4. UI Components

### 4.1 Leads Table Row (`Outreach` Column)
Placed immediately after `Status`:
- **3 compact pill buttons:** `1st`, `FU`, `Loom`
  - Inactive: subtle neutral pill (`+ 1st`, `+ FU`, `+ Loom` or clean label).
  - Active today: highlighted state with subtle color coding (`1st` blue, `FU` indigo/amber, `Loom` cyan/purple) and active checkmark/dot.
- **History badge button:** Shows total logged count (e.g., `3` or `·`) and opens an anchored **Outreach History Popover** (similar to `rowColorPopover`).

### 4.2 Outreach History Popover
Single shared floating popover anchored to the clicked lead's history button:
- Lists all logged entries for that lead sorted newest-first (`Type badge`, `Date`, `Delete` button).
- Includes a compact **"Add Past / Custom Entry"** row (`Type` select + `Date` input defaulting to today + `Add` button) so missed logs from earlier days can be backdated cleanly.

### 4.3 Mobile Lead Cards & Today's Focus Queue
- **Mobile Lead Cards:** Include the same `1st`, `FU`, `Loom`, and History buttons in a dedicated compact `Outreach Today` row.
- **Today's Focus Queue Cards:** Include the `1st`, `FU`, `Loom`, and History buttons alongside `Copy DM` and `+2d/+4d/+7d` bump controls so users can log outreach directly from the Focus Queue.

---

## 5. Daily Statistics & Analytics

### 5.1 Today's Outreach Strip (Leads View)
A compact summary bar directly above the sheet card (below the existing `stats-strip`) showing today's live activity:
- **Today's Total Touches**
- **First Touch Today**
- **Follow-ups Today**
- **Looms Sent Today**

Clicking `First Touch Today`, `Follow-ups Today`, `Looms Sent Today`, or `Total Today` toggles a quick filter on the Leads table to show only leads with that action logged today (with clear-filter integration).

### 5.2 Analytics View Enhancements
- **KPI Grid:** Add a **Today's Outreach** KPI card displaying today's total touches with `X 1st · Y FU · Z Loom` subtitle.
- **Daily Outreach Activity Chart (Chart.js stacked bar):**
  - Displays per-day stacked bars for **First Touch**, **Follow-up**, and **Loom Sent**.
  - Includes a range selector (`7d` / `14d` / `30d` / `All`) defaulting to `14d` (filling continuous calendar days for `7d`/`14d`/`30d` so quiet days show as `0` rather than disappearing).
- **Daily Breakdown Table:**
  - Compact scrollable table next to or below the chart showing each active date (most recent first, highlighting `Today`):
    `Date | First Touch | Follow-ups | Looms | Total`

---

## 6. Performance & Optimization

1. **Single-Pass Aggregation (`computeOutreachStats`):**
   - Compute today's per-lead action bitmask/set, today's global counts, and full daily buckets in **one single O(total log entries) pass**, reusing the result across `updateStats()` and `renderAnalytics()`.
2. **Event Delegation:**
   - Handle all row/mobile/focus quick-log and history-popover clicks via existing delegated listeners on `leadsTableBody`, `mobileLeadsList`, and `focusQueueContainer` instead of attaching listeners per row.
3. **Lazy Analytics Rendering:**
   - Only build/update the Daily Outreach Chart and Daily Breakdown Table when `activeTab === "analytics"`, matching the existing lazy chart pattern.
4. **Scoped DOM Updates & Pre-indexed Today Lookup:**
   - Use a single `today` ISO string per render pass and clean `Set`/`Map` lookups so filtering and rendering stay instantaneous even with 1,000+ leads.

---

## 7. Verification Plan

After implementation:
1. Verify existing `data/crm_data.json` loads cleanly with zero errors and `outreachLog` defaults safely to `[]`.
2. Verify 1-click logging (`1st`, `FU`, `Loom`) updates `outreachLog`, applies Smart Status Sync + `+3d` follow-up date, updates Today's Outreach strip counts, and persists via `crm_server.py`.
3. Verify toggling an active today pill removes today's entry, and `Ctrl+Z` Undo restores exact prior state (`outreachLog`, `status`, `followupDate`).
4. Verify Outreach History Popover supports adding backdated entries (e.g., yesterday) and deleting entries, and that Analytics stacked bar chart + daily breakdown table reflect multi-day totals accurately.
5. Verify Today quick-filter pills, Mobile cards, Focus Queue cards, Lock mode, CSV export/import, and JSON backup/restore.
