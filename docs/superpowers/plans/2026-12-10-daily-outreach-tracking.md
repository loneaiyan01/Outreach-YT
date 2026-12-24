# Daily Outreach Tracking & Statistics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 1-click daily outreach logging (`First Touch`, `Follow-up`, `Loom Sent`) to every lead row with dated history, smart status/follow-up sync, Today's Outreach live counters/filters, and day-by-day Analytics charts and breakdown table.

**Architecture:** Embed an `outreachLog` array (`[{ id, type, date, createdAt }]`) directly on each lead object inside `outreach_lead_tracker.html` so `crm_server.py`, `localStorage`, `IndexedDB`, Undo (`Ctrl+Z`), Trash, Snapshots, and JSON Backup/Restore/Merge preserve history automatically. Compute all daily buckets and today's per-lead lookup in a single O(N) pass (`computeOutreachStats`), and handle all row/card/focus-queue outreach clicks via event delegation.

**Tech Stack:** Single-file HTML/CSS/Vanilla JS (`outreach_lead_tracker.html`), local Chart.js (`vendor/chart.umd.min.js`), Python stdlib server (`crm_server.py`), Node.js `node:test` + `vm` harness for automated verification.

## Global Constraints

- Single-file frontend portability: keep all application code inside `outreach_lead_tracker.html` with zero external CDN/build dependencies.
- Valid `type` values: `"first_touch"`, `"followup"`, `"loom"`; date format: local `"YYYY-MM-DD"` via `getTodayISO()`.
- Backward compatibility: existing leads in `data/crm_data.json` without `outreachLog` must normalize cleanly to `[]`.
- Lock & Undo safety: all mutations must call `guardUnlocked()` and `pushUndo(...)` before altering state, then `persistState()`.
- Performance: single-pass aggregation (`computeOutreachStats`), event delegation on containers (`tbody`, `mobileLeadsList`, `focusQueueContainer`), lazy chart rendering only when `activeTab === "analytics"`.

---

### Task 1: Outreach Data Model, Normalization, Smart Sync & Single-Pass Aggregator

**Files:**
- Modify: `outreach_lead_tracker.html:2826-2885` (constants & sample data)
- Modify: `outreach_lead_tracker.html:3020-3030` (state variables & `chartInstances`)
- Modify: `outreach_lead_tracker.html:3944-3980` (`computeOutreachStats`, `updateStats`)
- Test: `tests/outreach_log.test.mjs` (new verification test script exercising the actual `<script>` logic via Node `vm`)

**Interfaces:**
- Consumes: `getTodayISO()`, `addDaysISO()`, `leads`, `guardUnlocked()`, `pushUndo()`, `persistState()`, `renderTable()`, `showToast()`, `undoLastAction()`
- Produces:
  - `OUTREACH_TYPES = ["first_touch", "followup", "loom"]`
  - `OUTREACH_META`
  - `normalizeOutreachLog(rawLog) -> Array<{ id: string, type: string, date: string, createdAt: string }>`
  - `normalizeLeadRecord(lead) -> object`
  - `computeOutreachStats(todayISO) -> { today: string, todayCounts: { first_touch: number, followup: number, loom: number, total: number }, todayByLeadId: Map<string, Set<string>>, dailyMap: Object<string, { first_touch: number, followup: number, loom: number, total: number }>, sortedDates: string[] }`
  - `applySmartStatusSync(lead, type, todayISO) -> boolean`
  - `toggleTodayOutreach(leadId, type) -> void`
  - `addOutreachEntry(leadId, type, dateISO) -> boolean`
  - `removeOutreachEntry(leadId, entryId) -> boolean`

- [ ] **Step 1: Write the failing test harness (`tests/outreach_log.test.mjs`)**

Create `tests/outreach_log.test.mjs` to load the inline `<script>` from `outreach_lead_tracker.html` inside a minimal DOM mock in Node `vm`, exposing internal helpers for direct unit testing of `normalizeOutreachLog`, `toggleTodayOutreach`, `applySmartStatusSync`, `addOutreachEntry`, `removeOutreachEntry`, and `computeOutreachStats`.

```javascript
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function loadTrackerContext() {
  const html = fs.readFileSync(path.resolve("outreach_lead_tracker.html"), "utf8");
  const scriptMatches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const appScript = scriptMatches[scriptMatches.length - 1][1];

  // Expose pure/state helpers for unit testing without altering app runtime behavior
  const instrumented = appScript.replace(
    "bootApp();",
    `globalThis.__crmTestApi = {
      getLeads: () => leads,
      setLeads: (v) => { leads = v; },
      getTodayISO,
      addDaysISO,
      normalizeOutreachLog,
      normalizeLeadRecord,
      computeOutreachStats,
      applySmartStatusSync,
      toggleTodayOutreach,
      addOutreachEntry,
      removeOutreachEntry,
      formatOutreachLogForCsv,
      parseOutreachLogFromCsv
    };`
  );

  const elements = new Map();
  function makeEl(id) {
    if (elements.has(id)) return elements.get(id);
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      checked: false,
      disabled: false,
      style: {},
      dataset: {},
      classList: {
        _set: new Set(),
        add(...c) { c.forEach((x) => this._set.add(x)); },
        remove(...c) { c.forEach((x) => this._set.delete(x)); },
        toggle(c, f) { if (f === undefined) { if (this._set.has(c)) this._set.delete(c); else this._set.add(c); } else if (f) this._set.add(c); else this._set.delete(c); },
        contains(c) { return this._set.has(c); }
      },
      addEventListener() {},
      removeEventListener() {},
      setAttribute() {},
      appendChild() {},
      querySelector() { return makeEl(id + "_q"); },
      querySelectorAll() { return []; },
      closest() { return null; },
      getBoundingClientRect() { return { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }; }
    };
    elements.set(id, el);
    return el;
  }

  const storage = new Map();
  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    window: {
      location: { protocol: "file:" },
      innerWidth: 1280,
      innerHeight: 900,
      addEventListener() {}
    },
    document: {
      documentElement: makeEl("html"),
      getElementById: (id) => makeEl(id),
      querySelector: (sel) => makeEl(sel),
      querySelectorAll: () => [],
      createElement: (tag) => makeEl("tag_" + tag + "_" + Math.random()),
      addEventListener() {},
      activeElement: null,
      visibilityState: "visible"
    },
    navigator: {}
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(instrumented, sandbox);
  return sandbox.__crmTestApi;
}

test("normalizeOutreachLog filters invalid items and preserves valid entries", () => {
  const api = loadTrackerContext();
  const normalized = api.normalizeOutreachLog([
    null,
    { type: "invalid", date: "2026-12-10" },
    { type: "first_touch", date: "bad-date" },
    { id: "x1", type: "first_touch", date: "2026-12-09" },
    { type: "loom", date: "2026-12-10", createdAt: "2026-12-10T01:00:00.000Z" }
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].id, "x1");
  assert.equal(normalized[0].type, "first_touch");
  assert.equal(normalized[1].type, "loom");
  assert.ok(normalized[1].id.startsWith("olog_"));
});

test("toggleTodayOutreach logs today, applies smart sync, and toggles off on second click", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const plus3 = api.addDaysISO(today, 3);
  api.setLeads([
    { id: "l1", date: today, name: "Lead 1", status: "Not contacted", followupDate: "", outreachLog: [] }
  ]);

  api.toggleTodayOutreach("l1", "first_touch");
  let lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 1);
  assert.equal(lead.outreachLog[0].type, "first_touch");
  assert.equal(lead.outreachLog[0].date, today);
  assert.equal(lead.status, "Contacted first");
  assert.equal(lead.followupDate, plus3);

  // Second click toggles today's first_touch off
  api.toggleTodayOutreach("l1", "first_touch");
  lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 0);
});

test("computeOutreachStats aggregates multi-day counts and today map in one pass", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const yest = api.addDaysISO(today, -1);
  api.setLeads([
    {
      id: "l1",
      status: "Contacted second",
      outreachLog: [
        { id: "a", type: "first_touch", date: yest, createdAt: "" },
        { id: "b", type: "followup", date: today, createdAt: "" }
      ]
    },
    {
      id: "l2",
      status: "Loom sent",
      outreachLog: [
        { id: "c", type: "first_touch", date: today, createdAt: "" },
        { id: "d", type: "loom", date: today, createdAt: "" }
      ]
    }
  ]);

  const stats = api.computeOutreachStats(today);
  assert.deepEqual(stats.todayCounts, { first_touch: 1, followup: 1, loom: 1, total: 3 });
  assert.deepEqual(stats.dailyMap[yest], { first_touch: 1, followup: 0, loom: 0, total: 1 });
  assert.deepEqual(stats.dailyMap[today], { first_touch: 1, followup: 1, loom: 1, total: 3 });
  assert.equal(stats.todayByLeadId.get("l2").has("loom"), true);
  assert.equal(stats.todayByLeadId.get("l1").has("first_touch"), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/outreach_log.test.mjs`
Expected: FAIL because `normalizeOutreachLog`, `computeOutreachStats`, `toggleTodayOutreach`, etc. are not defined yet.

- [ ] **Step 3: Implement core constants, normalization, smart sync, mutators, and single-pass aggregator in `outreach_lead_tracker.html`**

In `outreach_lead_tracker.html`:
1. Near line 2827 (after `AUTO_FOLLOWUP_STATUSES`), add:

```javascript
      const OUTREACH_TYPES = ["first_touch", "followup", "loom"];
      const OUTREACH_TYPE_SET = new Set(OUTREACH_TYPES);
      const OUTREACH_META = {
        first_touch: { label: "First Touch", shortLabel: "1st", color: "#007aff" },
        followup: { label: "Follow-up", shortLabel: "FU", color: "#ff9500" },
        loom: { label: "Loom Sent", shortLabel: "Loom", color: "#af52de" }
      };
      const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

      function normalizeOutreachLog(rawLog) {
        if (!Array.isArray(rawLog) || rawLog.length === 0) return [];
        const out = [];
        for (let i = 0; i < rawLog.length; i++) {
          const entry = rawLog[i];
          if (!entry || typeof entry !== "object") continue;
          const type = String(entry.type || "").trim();
          const date = String(entry.date || "").trim();
          if (!OUTREACH_TYPE_SET.has(type) || !ISO_DATE_RE.test(date)) continue;
          out.push({
            id: entry.id ? String(entry.id) : `olog_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
            type,
            date,
            createdAt: entry.createdAt ? String(entry.createdAt) : ""
          });
        }
        return out;
      }

      function normalizeLeadRecord(lead) {
        if (!lead || typeof lead !== "object") return lead;
        lead.outreachLog = normalizeOutreachLog(lead.outreachLog);
        return lead;
      }

      function normalizeLeadsCollection(list) {
        if (!Array.isArray(list)) return [];
        for (let i = 0; i < list.length; i++) {
          normalizeLeadRecord(list[i]);
        }
        return list;
      }
```

2. Near line 3005–3028, add state variables:
```javascript
      let outreachFilter = "ALL";
      let outreachRange = "14d";
      let activeHistoryLeadId = null;
      let lastOutreachStats = null;
```
and add `dailyOutreach: null` to `chartInstances`.

3. Before `updateStats()` (around line 3944), add `computeOutreachStats`, `applySmartStatusSync`, `toggleTodayOutreach`, `addOutreachEntry`, and `removeOutreachEntry`:

```javascript
      function computeOutreachStats(todayISO) {
        const today = todayISO || getTodayISO();
        const todayCounts = { first_touch: 0, followup: 0, loom: 0, total: 0 };
        const todayByLeadId = new Map();
        const dailyMap = Object.create(null);

        for (let i = 0; i < leads.length; i++) {
          const lead = leads[i];
          const log = Array.isArray(lead.outreachLog) ? lead.outreachLog : null;
          if (!log || log.length === 0) continue;

          for (let j = 0; j < log.length; j++) {
            const entry = log[j];
            if (!entry || !OUTREACH_TYPE_SET.has(entry.type) || !entry.date) continue;
            let dayBucket = dailyMap[entry.date];
            if (!dayBucket) {
              dayBucket = { first_touch: 0, followup: 0, loom: 0, total: 0 };
              dailyMap[entry.date] = dayBucket;
            }
            dayBucket[entry.type]++;
            dayBucket.total++;

            if (entry.date === today) {
              todayCounts[entry.type]++;
              todayCounts.total++;
              let leadSet = todayByLeadId.get(lead.id);
              if (!leadSet) {
                leadSet = new Set();
                todayByLeadId.set(lead.id, leadSet);
              }
              leadSet.add(entry.type);
            }
          }
        }

        const sortedDates = Object.keys(dailyMap).sort();
        const result = { today, todayCounts, todayByLeadId, dailyMap, sortedDates };
        lastOutreachStats = result;
        return result;
      }

      function applySmartStatusSync(lead, type, todayISO) {
        const today = todayISO || getTodayISO();
        let changed = false;
        if (type === "first_touch") {
          if (lead.status === "Not contacted") {
            lead.status = "Contacted first";
            changed = true;
          }
        } else if (type === "followup") {
          if (["Not contacted", "Contacted first", "Follow up needed"].includes(lead.status)) {
            lead.status = "Contacted second";
            changed = true;
          }
        } else if (type === "loom") {
          if (!["Closed", "Met", "Dead"].includes(lead.status)) {
            lead.status = "Loom sent";
            changed = true;
          }
        }

        if (!lead.followupDate || lead.followupDate <= today) {
          lead.followupDate = addDaysISO(today, 3);
          changed = true;
        }
        return changed;
      }

      function toggleTodayOutreach(leadId, type) {
        if (!guardUnlocked()) return;
        if (!OUTREACH_TYPE_SET.has(type)) return;
        const lead = leads.find((l) => l.id === leadId);
        if (!lead) return;
        const today = getTodayISO();
        const log = normalizeOutreachLog(lead.outreachLog);
        const existingIdx = log.findIndex((e) => e.type === type && e.date === today);
        const metaInfo = OUTREACH_META[type];

        if (existingIdx !== -1) {
          pushUndo(`Unlog ${metaInfo.label} today`);
          log.splice(existingIdx, 1);
          lead.outreachLog = log;
          persistState();
          renderTable();
          if (activeHistoryLeadId === leadId) renderOutreachHistoryPopover();
          showToast(`Removed today's ${metaInfo.label}`, "Undo", undoLastAction);
          return;
        }

        pushUndo(`Log ${metaInfo.label}`);
        log.push({
          id: `olog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          type,
          date: today,
          createdAt: new Date().toISOString()
        });
        lead.outreachLog = log;
        applySmartStatusSync(lead, type, today);
        persistState();
        renderTable();
        if (activeHistoryLeadId === leadId) renderOutreachHistoryPopover();
        showToast(`Logged ${metaInfo.label} for ${lead.name || "lead"}`, "Undo", undoLastAction);
      }

      function addOutreachEntry(leadId, type, dateISO) {
        if (!guardUnlocked()) return false;
        const cleanType = String(type || "").trim();
        const cleanDate = String(dateISO || "").trim();
        if (!OUTREACH_TYPE_SET.has(cleanType) || !ISO_DATE_RE.test(cleanDate)) {
          showToast("Choose a valid action type and date");
          return false;
        }
        const lead = leads.find((l) => l.id === leadId);
        if (!lead) return false;
        const today = getTodayISO();
        const metaInfo = OUTREACH_META[cleanType];
        pushUndo(`Add ${metaInfo.label} (${cleanDate})`);
        const log = normalizeOutreachLog(lead.outreachLog);
        log.push({
          id: `olog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          type: cleanType,
          date: cleanDate,
          createdAt: new Date().toISOString()
        });
        lead.outreachLog = log;
        if (cleanDate === today) applySmartStatusSync(lead, cleanType, today);
        persistState();
        renderTable();
        if (activeHistoryLeadId === leadId) renderOutreachHistoryPopover();
        showToast(`Added ${metaInfo.label} on ${cleanDate}`, "Undo", undoLastAction);
        return true;
      }

      function removeOutreachEntry(leadId, entryId) {
        if (!guardUnlocked()) return false;
        const lead = leads.find((l) => l.id === leadId);
        if (!lead) return false;
        const log = normalizeOutreachLog(lead.outreachLog);
        const idx = log.findIndex((e) => e.id === entryId);
        if (idx === -1) return false;
        const removed = log[idx];
        pushUndo(`Remove ${OUTREACH_META[removed.type].label} log`);
        log.splice(idx, 1);
        lead.outreachLog = log;
        persistState();
        renderTable();
        if (activeHistoryLeadId === leadId) renderOutreachHistoryPopover();
        showToast("Removed outreach log entry", "Undo", undoLastAction);
        return true;
      }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/outreach_log.test.mjs`
Expected: PASS (3 tests passing, note CSV helpers will be tested in Task 2 so add stub or test CSV in Task 2).

---

### Task 2: CSV Export/Import, Lead Normalization on Load/Restore & Sample Leads

**Files:**
- Modify: `outreach_lead_tracker.html:2885-2960` (`createSampleLeads`)
- Modify: `outreach_lead_tracker.html:3290-3325` (`loadState`)
- Modify: `outreach_lead_tracker.html:4910-4928` (`addNewLead`)
- Modify: `outreach_lead_tracker.html:5032-5130` (`exportCSV`, `importCSVText`)
- Modify: `outreach_lead_tracker.html:5230-5260` (`restoreJSONText`)
- Modify: `outreach_lead_tracker.html:6120-6155` (`bootApp`)
- Test: `tests/outreach_log.test.mjs`

**Interfaces:**
- Consumes: `normalizeOutreachLog`, `normalizeLeadsCollection`, `OUTREACH_TYPE_SET`, `ISO_DATE_RE`
- Produces: `formatOutreachLogForCsv(rawLog) -> string`, `parseOutreachLogFromCsv(rawStr) -> Array`

- [ ] **Step 1: Add failing CSV round-trip and lead normalization tests to `tests/outreach_log.test.mjs`**

```javascript
test("formatOutreachLogForCsv and parseOutreachLogFromCsv round-trip cleanly", () => {
  const api = loadTrackerContext();
  const formatted = api.formatOutreachLogForCsv([
    { id: "1", type: "followup", date: "2026-12-12" },
    { id: "2", type: "first_touch", date: "2026-12-09" },
    { id: "3", type: "loom", date: "2026-12-14" }
  ]);
  assert.equal(formatted, "first_touch@2026-12-09; followup@2026-12-12; loom@2026-12-14");

  const parsed = api.parseOutreachLogFromCsv(formatted);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].type, "first_touch");
  assert.equal(parsed[0].date, "2026-12-09");
  assert.equal(parsed[2].type, "loom");
  assert.equal(parsed[2].date, "2026-12-14");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/outreach_log.test.mjs`
Expected: FAIL (`formatOutreachLogForCsv` / `parseOutreachLogFromCsv` undefined).

- [ ] **Step 3: Add CSV format/parse helpers and wire normalization into all lead lifecycle entry points**

1. Add `formatOutreachLogForCsv` and `parseOutreachLogFromCsv` above `exportCSV()`:
```javascript
      function formatOutreachLogForCsv(rawLog) {
        const log = normalizeOutreachLog(rawLog);
        if (log.length === 0) return "";
        return [...log]
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((e) => `${e.type}@${e.date}`)
          .join("; ");
      }

      function parseOutreachLogFromCsv(rawStr) {
        const text = String(rawStr || "").trim();
        if (!text) return [];
        const entries = [];
        const parts = text.split(";").map((s) => s.trim()).filter(Boolean);
        for (let i = 0; i < parts.length; i++) {
          const [type, date] = parts[i].split("@").map((s) => (s || "").trim());
          if (OUTREACH_TYPE_SET.has(type) && ISO_DATE_RE.test(date)) {
            entries.push({
              id: `olog_csv_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
              type,
              date,
              createdAt: ""
            });
          }
        }
        return entries;
      }
```

2. Update `exportCSV()` headers and rows:
```javascript
        const headers = [
          "Date", "Username/Name", "Reach out link (X or Insta)", "Status",
          "Next or Follow-up Date", "YouTube link", "Website", "Notes 1", "Notes 2", "Notes 3", "Row Color", "Outreach Log"
        ];
        const rows = leads.map((l) => [
          l.date, l.name, l.reachLink, l.status, l.followupDate,
          l.youtubeLink, l.website, l.note1, l.note2, l.note3, normalizeRowColor(l.rowColor), formatOutreachLogForCsv(l.outreachLog)
        ]);
```

3. Update `importCSVText()` row object:
```javascript
            rowColor: normalizeRowColor(r[10]),
            outreachLog: parseOutreachLogFromCsv(r[11])
```

4. Add `outreachLog: []` in `addNewLead()` and sample entries in `createSampleLeads()`, and call `normalizeLeadsCollection(leads)` in `loadState()`, `restoreJSONText()` (both Replace and Merge), and `bootApp()` after loading `res.data.leads` (and when recovering from IDB/Trash/Snapshot).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/outreach_log.test.mjs`
Expected: PASS (all tests passing).

---

### Task 3: Today's Outreach Strip, Table `Outreach` Column, Mobile Cards, Focus Queue & Quick-Filter

**Files:**
- Modify: `outreach_lead_tracker.html:458-520` (Today's Outreach strip CSS)
- Modify: `outreach_lead_tracker.html:656-667` (`.col-outreach` width & `.outreach-cell` / `.olog-btn` CSS)
- Modify: `outreach_lead_tracker.html:2518-2569` (HTML for Today's Outreach strip + `Outreach` `<th>`)
- Modify: `outreach_lead_tracker.html:3944-4036` (`updateStats`, `getFilteredLeads`)
- Modify: `outreach_lead_tracker.html:4173-4455` (`renderOutreachCell`, `renderTable`, `renderMobileCards`, `renderFocusQueue`)
- Modify: `outreach_lead_tracker.html:5414-5441` (`handleActionClick`)
- Modify: `outreach_lead_tracker.html:5919-5933` (`outreachFilter` pill click + `clearFiltersBtn`)
- Test: `tests/outreach_log.test.mjs`

**Interfaces:**
- Consumes: `computeOutreachStats()`, `toggleTodayOutreach()`, `openOutreachHistoryPopover()`, `OUTREACH_TYPES`, `OUTREACH_META`, `outreachFilter`
- Produces: `renderOutreachCell(lead, todayTypesSet) -> string`, Today's Outreach filter integration in `getFilteredLeads()` and `updateStats()`

- [ ] **Step 1: Add failing filter & render helper tests to `tests/outreach_log.test.mjs`**

Test that `outreachFilter` (`"ANY"`, `"first_touch"`, `"followup"`, `"loom"`) filters `getFilteredLeads()` accurately to leads reached today, and that `renderOutreachCell()` renders active state classes for today's logged actions and total log count badge.

```javascript
test("outreachFilter filters leads reached today and renderOutreachCell marks today pills active", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const yest = api.addDaysISO(today, -1);
  api.setLeads([
    { id: "l1", date: today, name: "Alpha", status: "Contacted first", outreachLog: [{ id: "1", type: "first_touch", date: today }] },
    { id: "l2", date: yest, name: "Beta", status: "Contacted first", outreachLog: [{ id: "2", type: "first_touch", date: yest }] },
    { id: "l3", date: today, name: "Gamma", status: "Loom sent", outreachLog: [{ id: "3", type: "loom", date: today }] }
  ]);
  api.setOutreachFilter("first_touch");
  const filteredFirst = api.getFilteredLeads();
  assert.deepEqual(filteredFirst.map((l) => l.id), ["l1"]);

  api.setOutreachFilter("ANY");
  const filteredAny = api.getFilteredLeads();
  assert.deepEqual(filteredAny.map((l) => l.id), ["l1", "l3"]);

  const stats = api.computeOutreachStats(today);
  const html = api.renderOutreachCell(api.getLeads()[0], stats.todayByLeadId.get("l1"));
  assert.match(html, /data-olog-type="first_touch"/);
  assert.match(html, /olog-btn is-done/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/outreach_log.test.mjs`
Expected: FAIL (`setOutreachFilter` / `renderOutreachCell` not exposed/implemented yet).

- [ ] **Step 3: Add HTML, CSS, and JS for Today's Outreach strip, Table column, Mobile card & Focus Queue buttons**

1. **CSS additions** in `outreach_lead_tracker.html`:
   - `.today-outreach-bar` & `.today-pill`: compact 1-row Apple-style bar with 4 clickable filter pills (`Today: Total`, `First Touch`, `Follow-ups`, `Looms Sent`), responsive wrapping on mobile, subtle colored indicator dots, active blue border when `outreachFilter` matches.
   - `.col-outreach { width: 174px; }`, `.outreach-cell`, `.olog-btn`, `.olog-btn.is-done` (with distinct light/dark theme tints for `first_touch`, `followup`, `loom`), and `.olog-hist-btn` (compact count/history trigger).
2. **HTML additions**:
   - Directly below `</section>` of `.stats-strip` (line 2518), add:
     ```html
      <section class="today-outreach-bar" id="todayOutreachBar" aria-label="Today's Outreach Activity">
        <span class="today-bar-title">Today's Outreach</span>
        <div class="today-pills-group">
          <button type="button" class="today-pill" data-outreach-filter="ANY">
            <span class="today-pill-dot dot-total"></span>
            <span class="today-pill-label">Total Today</span>
            <strong class="today-pill-count" id="todayTotalCount">0</strong>
          </button>
          <button type="button" class="today-pill" data-outreach-filter="first_touch">
            <span class="today-pill-dot dot-first"></span>
            <span class="today-pill-label">First Touch</span>
            <strong class="today-pill-count" id="todayFirstCount">0</strong>
          </button>
          <button type="button" class="today-pill" data-outreach-filter="followup">
            <span class="today-pill-dot dot-followup"></span>
            <span class="today-pill-label">Follow-ups</span>
            <strong class="today-pill-count" id="todayFollowupCount">0</strong>
          </button>
          <button type="button" class="today-pill" data-outreach-filter="loom">
            <span class="today-pill-dot dot-loom"></span>
            <span class="today-pill-label">Looms Sent</span>
            <strong class="today-pill-count" id="todayLoomCount">0</strong>
          </button>
        </div>
      </section>
     ```
   - In `<table><thead><tr>`, immediately after `<th class="col-status sortable" ...>...</th>`, add:
     `<th class="col-outreach">Outreach Today</th>`
3. **JS updates**:
   - Implement `renderOutreachCell(lead, todayTypesSet)`:
     Renders the 3 `data-olog-id` + `data-olog-type` pill buttons (`1st`, `FU`, `Loom`, marked `is-done` when `todayTypesSet && todayTypesSet.has(type)`) plus a `data-olog-history-id` button displaying total log count (or `Log` icon when 0).
   - Update `updateStats()` to call `const oStats = computeOutreachStats(getTodayISO());`, populate `todayTotalCount`, `todayFirstCount`, `todayFollowupCount`, `todayLoomCount`, toggle `.active` on `.today-pill[data-outreach-filter]`, and pass `oStats` into `renderAnalytics(oStats)` if `activeTab === "analytics"`.
   - Update `getFilteredLeads()`: if `outreachFilter !== "ALL"`, use `lastOutreachStats || computeOutreachStats(getTodayISO())` and check `todayByLeadId.get(lead.id)` (`ANY` requires size > 0; specific type requires `.has(outreachFilter)`).
   - Update `renderTable()`, mobile cards, and `renderFocusQueue()` to use `stats.todayByLeadId.get(lead.id)` and inject `renderOutreachCell(...)`.
   - Update `hasFilters` in `renderTable()` and `addNewLead()` / `clearFiltersBtn` to include `outreachFilter !== "ALL"` and reset `outreachFilter = "ALL"`.
   - Update `handleActionClick()` to handle `[data-olog-id]` (`toggleTodayOutreach`) and `[data-olog-history-id]` (`openOutreachHistoryPopover`).
   - Add delegated listener on `#todayOutreachBar` to toggle `outreachFilter` and re-render.
   - Expose `setOutreachFilter` and `renderOutreachCell` on `__crmTestApi` in the test harness (keep the harness synced with the new helper).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/outreach_log.test.mjs`
Expected: PASS.

---

### Task 4: Outreach History Popover (View, Backdate & Delete Entries)

**Files:**
- Modify: `outreach_lead_tracker.html:796-835` (`.olog-history-popover` CSS)
- Modify: `outreach_lead_tracker.html:2720-2745` (`#outreachHistoryPopover` HTML next to `#rowColorPopover`)
- Modify: `outreach_lead_tracker.html:4155-4172` (`openOutreachHistoryPopover`, `closeOutreachHistoryPopover`, `renderOutreachHistoryPopover`)
- Modify: `outreach_lead_tracker.html:5544-5562` (outside-click, scroll, resize close listeners + popover action listeners)
- Modify: `outreach_lead_tracker.html:6056-6063` (`Escape` key handler)

**Interfaces:**
- Consumes: `addOutreachEntry()`, `removeOutreachEntry()`, `OUTREACH_META`, `normalizeOutreachLog()`, `getTodayISO()`, `guardUnlocked()`
- Produces: `openOutreachHistoryPopover(leadId, anchorEl)`, `closeOutreachHistoryPopover()`, `renderOutreachHistoryPopover()`

- [ ] **Step 1: Add CSS & HTML for `#outreachHistoryPopover`**

Place `#outreachHistoryPopover` right after `#rowColorPopover` in the DOM, styled consistently with `.row-color-popover` / `.data-popover` (280px–310px floating card with `--bg-surface`, `--shadow-float`, `--radius-md`, header with lead name + close button, scrollable list of dated entries with colored type pill + date + delete `×` button, and a bottom form row: `<select>` (`first_touch` / `followup` / `loom`) + `<input type="date">` + `Add` button).

- [ ] **Step 2: Implement `openOutreachHistoryPopover`, `renderOutreachHistoryPopover`, `closeOutreachHistoryPopover`, and listeners**

- Clicking `[data-olog-history-id]` opens the popover anchored below/above the clicked button (viewport-clamped just like `openRowColorPopover`).
- Clicking the Add button calls `addOutreachEntry(activeHistoryLeadId, typeVal, dateVal)`.
- Clicking a delete entry button calls `removeOutreachEntry(activeHistoryLeadId, entryId)`.
- Outside click, table scroll, window scroll/resize, `switchTab()`, and `Escape` close the popover cleanly.
- If `isLocked` is true when opening, show read-only history (hide/disable Add and Delete controls rather than blocking viewing history!).

- [ ] **Step 3: Verify syntax & run tests**

Run: `node --test tests/outreach_log.test.mjs`
Expected: PASS.

---

### Task 5: Analytics Tab — Today's Outreach KPI Card, Daily Stacked Bar Chart (7d/14d/30d/All) & Daily Breakdown Table

**Files:**
- Modify: `outreach_lead_tracker.html:1368-1460` & `1801-1890` (`.kpi-grid` 5-column responsive layout + `.daily-breakdown-wrap` / `.range-segmented` CSS)
- Modify: `outreach_lead_tracker.html:2627-2694` (5th KPI card `Today's Touches` + full-width Daily Outreach Activity Chart + Daily Breakdown Table card in `#analyticsView`)
- Modify: `outreach_lead_tracker.html:4478-4690` (`renderAnalytics(precomputedStats)`, `buildDailySeries(stats, range)`, `renderDailyBreakdownTable(stats)`)
- Modify: `outreach_lead_tracker.html:5930-5945` (`range` button listener on `#outreachRangeGroup`)
- Test: `tests/outreach_log.test.mjs`

**Interfaces:**
- Consumes: `computeOutreachStats()`, `chartInstances.dailyOutreach`, `outreachRange`, `addDaysISO()`, `getTodayISO()`, `OUTREACH_META`
- Produces: `buildDailyOutreachSeries(stats, range) -> { labels: string[], firstTouch: number[], followup: number[], loom: number[], totals: number[] }`

- [ ] **Step 1: Write failing test for `buildDailyOutreachSeries` in `tests/outreach_log.test.mjs`**

Verify that `buildDailyOutreachSeries(stats, "7d")` returns exactly 7 continuous calendar days ending at `today` with `0`s filled for empty days, and `"all"` returns all active `sortedDates` (or `[today]` when empty).

```javascript
test("buildDailyOutreachSeries fills continuous calendar days for 7d and uses active dates for all", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const threeDaysAgo = api.addDaysISO(today, -3);
  api.setLeads([
    {
      id: "l1",
      outreachLog: [
        { id: "1", type: "first_touch", date: threeDaysAgo },
        { id: "2", type: "followup", date: today },
        { id: "3", type: "loom", date: today }
      ]
    }
  ]);
  const stats = api.computeOutreachStats(today);
  const s7 = api.buildDailyOutreachSeries(stats, "7d");
  assert.equal(s7.labels.length, 7);
  assert.equal(s7.labels[6], today);
  assert.equal(s7.firstTouch[3], 1);
  assert.equal(s7.followup[6], 1);
  assert.equal(s7.loom[6], 1);
  assert.equal(s7.totals[0], 0);

  const sAll = api.buildDailyOutreachSeries(stats, "all");
  assert.deepEqual(sAll.labels, [threeDaysAgo, today]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/outreach_log.test.mjs`
Expected: FAIL (`buildDailyOutreachSeries` not defined).

- [ ] **Step 3: Implement Analytics KPI card, Daily Stacked Bar Chart, Range Toggle, and Daily Breakdown Table**

1. Update `.kpi-grid` to `repeat(5, minmax(0, 1fr))` on desktop, `repeat(2, minmax(0, 1fr))` at `<=1024px`, `1fr` at `<=600px`.
2. Add the 5th KPI card (`Today's Touches` with `#kpiTodayTouches` and `#kpiTodaySub`).
3. Add a full-width `.chart-card.chart-card-wide` (`grid-column: 1 / -1` on desktop) in `.charts-grid` containing:
   - Header with title **"Daily Outreach Activity"**, subtitle, and segmented range buttons (`7d`, `14d`, `30d`, `All`).
   - Split body (`.daily-analytics-split`: 2fr chart + 1.15fr scrollable Daily Breakdown Table) so you see both the visual stacked bar chart (`First Touch`, `Follow-up`, `Loom Sent`) and exact per-day numbers (`Date | 1st | FU | Loom | Total`) side by side on desktop (stacked on `<1024px`).
4. Implement `buildDailyOutreachSeries(stats, range)` and render `chartInstances.dailyOutreach` (Chart.js stacked bar chart: `scales.x.stacked = true`, `scales.y.stacked = true`) plus `#dailyOutreachTableBody` inside `renderAnalytics(precomputedStats)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/outreach_log.test.mjs`
Expected: PASS.

---

### Task 6: Final Integration Check & `crm_server.py` Persistence Smoke Test

**Files:**
- Verify: `outreach_lead_tracker.html`
- Verify: `tests/outreach_log.test.mjs`
- Verify: `crm_server.py` (read-only compatibility check with `outreachLog` payload in a temp/in-memory or non-destructive check)

- [ ] **Step 1: Run full Node test suite**

Run: `node --test tests/outreach_log.test.mjs`
Expected: All tests PASS with 0 failures.

- [ ] **Step 2: Verify `outreach_lead_tracker.html` inline script parses cleanly with zero SyntaxErrors and existing `data/crm_data.json` loads and aggregates cleanly**

Run a Node verification script checking:
- Script extraction compiles cleanly (`new vm.Script(...)`)
- Loading the real `data/crm_data.json` leads through `normalizeLeadsCollection` + `computeOutreachStats` yields 0 errors and preserves every existing lead field untouched.

- [ ] **Step 3: Verify `crm_server.py` `save_data_payload` preserves `outreachLog` on leads**

Run a Python test (`python -c ...`) importing `crm_server` and verifying `save_data_payload` or JSON round-trip with a temp `DATA_FILE` path preserves `outreachLog` intact without touching real `data/crm_data.json`.

---

## Self-Review Against Spec

1. **Spec Section 2 (Data Model & Persistence):** Covered in Tasks 1 & 2 (`outreachLog` schema, `normalizeOutreachLog`, CSV export/import, JSON/IDB/server persistence).
2. **Spec Section 3 (Interaction Rules & Smart Sync):** Covered in Task 1 (`toggleTodayOutreach`, `applySmartStatusSync`, `addOutreachEntry`, `removeOutreachEntry`, `pushUndo`, `guardUnlocked`).
3. **Spec Section 4 (UI Components):** Covered in Tasks 3 & 4 (`Outreach` column, 3 pills + history badge, `#outreachHistoryPopover` with view/backdate/delete, mobile cards, Focus Queue cards).
4. **Spec Section 5 (Daily Statistics & Analytics):** Covered in Tasks 3 & 5 (Today's Outreach strip + clickable filters, 5th KPI card, stacked daily Chart.js bar chart with `7d`/`14d`/`30d`/`All`, Daily Breakdown Table).
5. **Spec Section 6 (Performance & Optimization):** Covered across Tasks 1, 3, 5 (single-pass `computeOutreachStats`, event delegation, lazy analytics rendering).
6. **Placeholders / Consistency:** No TBDs or undefined symbols; every helper name and ID matches across tasks.
