import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function loadTrackerContext(seedStorage = {}) {
  const html = fs.readFileSync(path.resolve("outreach_lead_tracker.html"), "utf8");
  const scriptMatches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
  const appScript = scriptMatches[scriptMatches.length - 1][1];

  // Expose pure/state helpers for unit testing without altering app runtime behavior
  const instrumented = appScript.replace(
    "bootApp();",
    `globalThis.__crmTestApi = {
      STORAGE_KEY,
      getLeads: () => leads,
      setLeads: (v) => { leads = v; },
      getTodayISO,
      addDaysISO,
      normalizeOutreachLog,
      normalizeLeadRecord,
      normalizeLeadsCollection,
      formatOutreachLogForCsv,
      parseOutreachLogFromCsv,
      loadState,
      createSampleLeads,
      addNewLead,
      exportCSV,
      parseCSV,
      computeOutreachStats,
      applySmartStatusSync,
      toggleTodayOutreach,
      addOutreachEntry,
      removeOutreachEntry,
      toggleOutreachEntryReply,
      toggleLatestOutreachReply,
      setOutreachFilter: (v) => { outreachFilter = v; },
      getOutreachFilter: () => outreachFilter,
      getFilteredLeads,
      renderOutreachCell,
      patchLeadRowUI,
      updateStats,
      renderTable,
      bumpFollowup,
      handleFieldChange,
      renderFocusQueue,
      handleActionClick,
      openOutreachHistoryPopover,
      closeOutreachHistoryPopover,
      renderOutreachHistoryPopover,
      getActiveHistoryLeadId: () => activeHistoryLeadId,
      buildDailyOutreachSeries,
      renderDailyOutreachChart,
      syncOutreachRangeButtons,
      renderAnalytics,
      switchTab,
      getActiveTab: () => activeTab,
      setActiveTab: (v) => { activeTab = v; },
      getOutreachRange: () => outreachRange,
      setOutreachRange: (v) => { outreachRange = v; },
      getChartInstances: () => chartInstances,
      setChartCtor: (fn) => { globalThis.Chart = fn; },
      undoLastAction,
      openRowColorPopover,
      setLocked: (v) => { isLocked = Boolean(v); applyLockUI(); },
      getWin: () => window
    };`
  );

  const elements = new Map();
  function makeEl(id) {
    if (elements.has(id)) return elements.get(id);
    const attrs = {};
    const listeners = {};
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      checked: false,
      disabled: false,
      style: {},
      dataset: {},
      _listeners: listeners,
      classList: {
        _set: new Set(),
        add(...c) { c.forEach((x) => this._set.add(x)); },
        remove(...c) { c.forEach((x) => this._set.delete(x)); },
        toggle(c, f) {
          if (f === undefined) {
            if (this._set.has(c)) {
              this._set.delete(c);
              return false;
            }
            this._set.add(c);
            return true;
          }
          if (f) {
            this._set.add(c);
            return true;
          }
          this._set.delete(c);
          return false;
        },
        contains(c) { return this._set.has(c); }
      },
      addEventListener(type, fn) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners[type]) return;
        listeners[type] = listeners[type].filter((f) => f !== fn);
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      setAttribute(k, v) { attrs[k] = String(v); },
      appendChild() {},
      remove() {},
      focus() {},
      click() {},
      scrollIntoView() {},
      querySelector() { return makeEl(id + "_q"); },
      querySelectorAll() { return []; },
      closest() { return null; },
      getContext() { return {}; },
      getBoundingClientRect() { return { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }; }
    };
    elements.set(id, el);
    return el;
  }

  const storage = new Map(Object.entries(seedStorage));
  let lastExportedCsv = "";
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
    Blob: class MockBlob {
      constructor(parts) { this.content = parts.join(""); }
    },
    URL: {
      createObjectURL(blob) { lastExportedCsv = blob.content; return "blob:mock"; },
      revokeObjectURL() {}
    },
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
      body: makeEl("body"),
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
  sandbox.__crmTestApi.getLastExportedCsv = () => lastExportedCsv;
  sandbox.__crmTestApi.getEl = (id) => makeEl(id);
  return sandbox.__crmTestApi;
}

const toPlain = (v) => JSON.parse(JSON.stringify(v));

test("normalizeOutreachLog filters invalid items and preserves valid entries", () => {
  const api = loadTrackerContext();
  assert.deepEqual(toPlain(api.normalizeOutreachLog(null)), []);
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

test("normalizeLeadRecord and normalizeLeadsCollection ensure outreachLog defaults to []", () => {
  const api = loadTrackerContext();
  const leads = api.normalizeLeadsCollection([
    { id: "l1", name: "No log" },
    { id: "l2", name: "With log", outreachLog: [{ id: "e1", type: "followup", date: "2026-12-08" }, { type: "bad", date: "2026-12-08" }] }
  ]);
  assert.deepEqual(toPlain(leads[0].outreachLog), []);
  assert.equal(leads[1].outreachLog.length, 1);
  assert.equal(leads[1].outreachLog[0].id, "e1");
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

test("applySmartStatusSync respects status progression and terminal statuses", () => {
  const api = loadTrackerContext();
  const today = "2026-12-10";
  const plus3 = "2026-12-13";

  const leadFollowup = { id: "a", status: "Contacted first", followupDate: "2026-12-09" };
  api.applySmartStatusSync(leadFollowup, "followup", today);
  assert.equal(leadFollowup.status, "Contacted second");
  assert.equal(leadFollowup.followupDate, plus3);

  const leadLoom = { id: "b", status: "Contacted second", followupDate: "2026-12-20" };
  api.applySmartStatusSync(leadLoom, "loom", today);
  assert.equal(leadLoom.status, "Loom sent");
  assert.equal(leadLoom.followupDate, "2026-12-20");

  const leadClosed = { id: "c", status: "Closed", followupDate: "2026-12-15" };
  const changed = api.applySmartStatusSync(leadClosed, "loom", today);
  assert.equal(changed, false);
  assert.equal(leadClosed.status, "Closed");
});

test("addOutreachEntry skips smart sync for past dates and applies it for today", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const past = api.addDaysISO(today, -5);
  const plus3 = api.addDaysISO(today, 3);
  api.setLeads([
    { id: "l1", date: past, name: "Past Lead", status: "Not contacted", followupDate: "", outreachLog: [] }
  ]);

  // Invalid inputs rejected
  assert.equal(api.addOutreachEntry("l1", "bogus", past), false);
  assert.equal(api.addOutreachEntry("l1", "first_touch", "not-a-date"), false);

  // Custom past date does not overwrite current status or followupDate
  assert.equal(api.addOutreachEntry("l1", "first_touch", past), true);
  let lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 1);
  assert.equal(lead.outreachLog[0].date, past);
  assert.equal(lead.status, "Not contacted");
  assert.equal(lead.followupDate, "");

  // Today's date applies smart sync
  assert.equal(api.addOutreachEntry("l1", "followup", today), true);
  lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 2);
  assert.equal(lead.status, "Contacted second");
  assert.equal(lead.followupDate, plus3);
});

test("removeOutreachEntry removes matching entry by id and handles missing ids", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  api.setLeads([
    {
      id: "l1",
      name: "Lead 1",
      status: "Contacted first",
      followupDate: "",
      outreachLog: [
        { id: "e1", type: "first_touch", date: today, createdAt: "" },
        { id: "e2", type: "loom", date: today, createdAt: "" }
      ]
    }
  ]);

  assert.equal(api.removeOutreachEntry("missing", "e1"), false);
  assert.equal(api.removeOutreachEntry("l1", "missing"), false);
  assert.equal(api.removeOutreachEntry("l1", "e1"), true);

  const lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 1);
  assert.equal(lead.outreachLog[0].id, "e2");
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
  assert.deepEqual(toPlain(stats.todayCounts), { first_touch: 1, followup: 1, loom: 1, total: 3 });
  assert.deepEqual(toPlain(stats.dailyMap[yest]), { first_touch: 1, followup: 0, loom: 0, total: 1 });
  assert.deepEqual(toPlain(stats.dailyMap[today]), { first_touch: 1, followup: 1, loom: 1, total: 3 });
  assert.deepEqual(toPlain(stats.sortedDates), [yest, today]);
  assert.equal(stats.todayByLeadId.get("l2").has("loom"), true);
  assert.equal(stats.todayByLeadId.get("l1").has("first_touch"), false);
});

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

  // Empty and malformed inputs handled safely
  assert.equal(api.formatOutreachLogForCsv([]), "");
  assert.deepEqual(toPlain(api.parseOutreachLogFromCsv("")), []);
  const filtered = api.parseOutreachLogFromCsv("bogus@2026-12-10; first_touch@bad-date; loom@2026-12-15");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].type, "loom");
  assert.equal(filtered[0].date, "2026-12-15");
});

test("loadState normalizes legacy leads without outreachLog and filters invalid entries", () => {
  const api = loadTrackerContext({
    apple_outreach_tracker_v1: JSON.stringify([
      { id: "legacy_1", name: "Legacy Lead", status: "Not contacted" },
      {
        id: "legacy_2",
        name: "Partial Log Lead",
        outreachLog: [
          { id: "ok1", type: "first_touch", date: "2026-12-09" },
          { type: "unknown", date: "2026-12-09" }
        ]
      }
    ])
  });

  api.loadState();
  const loaded = api.getLeads();
  assert.equal(loaded.length, 2);
  assert.deepEqual(toPlain(loaded[0].outreachLog), []);
  assert.equal(loaded[1].outreachLog.length, 1);
  assert.equal(loaded[1].outreachLog[0].id, "ok1");
});

test("addNewLead initializes outreachLog and createSampleLeads includes valid outreachLog history", () => {
  const api = loadTrackerContext();
  const samples = api.createSampleLeads();
  assert.ok(samples.length >= 5);
  const totalSampleEntries = samples.reduce((sum, s) => {
    assert.ok(Array.isArray(s.outreachLog));
    assert.equal(api.normalizeOutreachLog(s.outreachLog).length, s.outreachLog.length);
    return sum + s.outreachLog.length;
  }, 0);
  assert.ok(totalSampleEntries > 0, "Sample leads should contain outreachLog entries for Analytics & Today view");

  api.setLeads([]);
  api.addNewLead();
  const added = api.getLeads()[0];
  assert.deepEqual(toPlain(added.outreachLog), []);
});

test("exportCSV includes Outreach Log column that round-trips via parseCSV and parseOutreachLogFromCsv", () => {
  const api = loadTrackerContext();
  api.setLeads([
    {
      id: "l_csv",
      date: "2026-12-09",
      name: "CSV Lead",
      reachLink: "https://x.com/csvlead",
      status: "Loom sent",
      followupDate: "2026-12-12",
      youtubeLink: "https://youtube.com/@csvlead",
      website: "https://csvlead.io",
      note1: "n1",
      note2: "n2",
      note3: "n3",
      rowColor: "blue",
      outreachLog: [
        { id: "e1", type: "loom", date: "2026-12-11", createdAt: "" },
        { id: "e2", type: "first_touch", date: "2026-12-09", createdAt: "" }
      ]
    }
  ]);

  api.exportCSV();
  const csvText = api.getLastExportedCsv();
  const rows = api.parseCSV(csvText);
  assert.equal(rows.length, 2);
  assert.equal(rows[0][11], "Outreach Log");
  assert.equal(rows[1][11], "first_touch@2026-12-09; loom@2026-12-11");

  const parsedLog = api.parseOutreachLogFromCsv(rows[1][11]);
  assert.equal(parsedLog.length, 2);
  assert.equal(parsedLog[0].type, "first_touch");
  assert.equal(parsedLog[0].date, "2026-12-09");
  assert.equal(parsedLog[1].type, "loom");
  assert.equal(parsedLog[1].date, "2026-12-11");
});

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

  api.setOutreachFilter("loom");
  const filteredLoom = api.getFilteredLeads();
  assert.deepEqual(filteredLoom.map((l) => l.id), ["l3"]);

  const stats = api.computeOutreachStats(today);
  const html = api.renderOutreachCell(api.getLeads()[0], stats.todayByLeadId.get("l1"));
  assert.match(html, /data-olog-type="first_touch"/);
  assert.match(html, /olog-btn is-done/);
  assert.match(html, /data-olog-history-id="l1"/);
});

test("updateStats updates Today's Outreach counters and addNewLead resets outreachFilter", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const yest = api.addDaysISO(today, -1);
  api.setLeads([
    {
      id: "l1",
      date: today,
      name: "Alpha",
      status: "Contacted second",
      followupDate: today,
      outreachLog: [
        { id: "1", type: "first_touch", date: yest },
        { id: "2", type: "followup", date: today }
      ]
    },
    {
      id: "l2",
      date: today,
      name: "Beta",
      status: "Loom sent",
      followupDate: today,
      outreachLog: [
        { id: "3", type: "first_touch", date: today },
        { id: "4", type: "loom", date: today }
      ]
    }
  ]);

  api.setOutreachFilter("followup");
  api.renderTable();

  assert.equal(api.getEl("todayTotalCount").textContent, "3");
  assert.equal(api.getEl("todayFirstCount").textContent, "1");
  assert.equal(api.getEl("todayFollowupCount").textContent, "1");
  assert.equal(api.getEl("todayLoomCount").textContent, "1");
  assert.equal(api.getEl("clearFiltersBtn").style.display, "inline-flex");
  assert.match(api.getEl("leadsTableBody").innerHTML, /data-olog-id="l1"/);
  assert.match(api.getEl("mobileLeadsList").innerHTML, /data-olog-id="l1"/);

  api.renderFocusQueue();
  assert.match(api.getEl("focusQueueContainer").innerHTML, /data-olog-id="l1"/);

  api.addNewLead();
  assert.equal(api.getOutreachFilter(), "ALL");
});

test("handleActionClick delegates outreach toggles and safely guards missing history popover", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  api.setLeads([
    { id: "l1", date: today, name: "Alpha", status: "Not contacted", followupDate: "", outreachLog: [] }
  ]);

  api.handleActionClick({
    target: {
      closest(sel) {
        if (sel === "[data-olog-id]") return { dataset: { ologId: "l1", ologType: "first_touch" } };
        return null;
      }
    }
  });
  assert.equal(api.getLeads()[0].outreachLog.length, 1);
  assert.equal(api.getLeads()[0].outreachLog[0].type, "first_touch");
  assert.equal(api.getLeads()[0].status, "Contacted first");

  let stopped = false;
  assert.doesNotThrow(() => {
    api.handleActionClick({
      target: {
        closest(sel) {
          if (sel === "[data-olog-history-id]") {
            return { dataset: { ologHistoryId: "l1" } };
          }
          return null;
        }
      },
      stopPropagation() { stopped = true; }
    });
  });
  // e.stopPropagation() is called on event object
  assert.equal(stopped, true);
});

test("openOutreachHistoryPopover and renderOutreachHistoryPopover sort newest-first, escape values, and stay open on mutations", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  api.setLeads([
    {
      id: 'lead_"1"',
      date: "2026-12-01",
      name: '<img src=x onerror="alert(1)">',
      status: "Contacted second",
      outreachLog: [
        { id: 'e_old', type: "first_touch", date: "2026-12-02", createdAt: "2026-12-02T10:00:00.000Z" },
        { id: 'e_mid_1', type: "followup", date: "2026-12-05", createdAt: "2026-12-05T08:00:00.000Z" },
        { id: 'e_"xss"', type: "loom", date: "2026-12-05", createdAt: "2026-12-05T15:00:00.000Z" }
      ]
    }
  ]);

  const anchor = {
    getBoundingClientRect: () => ({ top: 100, bottom: 124, left: 500, right: 540, width: 40, height: 24 })
  };
  api.openOutreachHistoryPopover('lead_"1"', anchor);

  const pop = api.getEl("outreachHistoryPopover");
  assert.equal(pop.classList.contains("open"), true);
  assert.equal(api.getActiveHistoryLeadId(), 'lead_"1"');
  assert.equal(api.getEl("ologPopDate").value, today);

  // Title uses textContent (no HTML injection in innerHTML)
  assert.equal(api.getEl("ologPopTitle").textContent, '<img src=x onerror="alert(1)">');
  assert.equal(api.getEl("ologPopTitle").innerHTML, "");

  // List renders newest-first: e_"xss" (2026-12-05T15) -> e_mid_1 (2026-12-05T08) -> e_old (2026-12-02)
  const listHtml = api.getEl("ologPopList").innerHTML;
  const idxLoom = listHtml.indexOf("2026-12-05");
  const idxSecondSameDay = listHtml.indexOf("Follow-up");
  const idxOld = listHtml.indexOf("2026-12-02");
  assert.ok(idxLoom !== -1 && idxSecondSameDay !== -1 && idxOld !== -1);
  assert.ok(listHtml.indexOf("Loom Sent") < idxSecondSameDay);
  assert.ok(idxSecondSameDay < idxOld);

  // Entry ID quotes escaped safely
  assert.match(listHtml, /data-olog-entry-id="e_&quot;xss&quot;"/);
  assert.doesNotMatch(listHtml, /<img/);

  // Adding and removing an entry keeps the popover open and updates the list
  assert.equal(api.addOutreachEntry('lead_"1"', "followup", "2026-12-09"), true);
  assert.equal(pop.classList.contains("open"), true);
  assert.match(api.getEl("ologPopList").innerHTML, /2026-12-09/);

  assert.equal(api.removeOutreachEntry('lead_"1"', "e_old"), true);
  assert.equal(pop.classList.contains("open"), true);
  assert.doesNotMatch(api.getEl("ologPopList").innerHTML, /2026-12-02/);

  // Removing the lead closes the popover on re-render
  api.setLeads([]);
  api.renderOutreachHistoryPopover();
  assert.equal(pop.classList.contains("open"), false);
  assert.equal(api.getActiveHistoryLeadId(), null);
});

test("outreach history popover allows read-only viewing when locked and disables/hides Add & Delete controls", () => {
  const api = loadTrackerContext();
  api.setLeads([
    {
      id: "l_lock",
      date: "2026-12-01",
      name: "Locked Lead",
      status: "Contacted first",
      outreachLog: [
        { id: "e1", type: "first_touch", date: "2026-12-04", createdAt: "2026-12-04T09:00:00.000Z" }
      ]
    }
  ]);

  api.setLocked(true);
  api.openOutreachHistoryPopover("l_lock");

  const pop = api.getEl("outreachHistoryPopover");
  assert.equal(pop.classList.contains("open"), true);
  assert.match(api.getEl("ologPopList").innerHTML, /First Touch/);
  assert.match(api.getEl("ologPopList").innerHTML, /2026-12-04/);
  assert.doesNotMatch(api.getEl("ologPopList").innerHTML, /data-olog-entry-id/);

  assert.equal(api.getEl("ologPopForm").classList.contains("hidden"), true);
  assert.equal(api.getEl("ologPopLockedNote").classList.contains("hidden"), false);
  assert.equal(api.getEl("ologPopType").disabled, true);
  assert.equal(api.getEl("ologPopDate").disabled, true);
  assert.equal(api.getEl("ologPopAddBtn").disabled, true);

  // Unlocking restores Add & Delete controls immediately
  api.setLocked(false);
  assert.equal(pop.classList.contains("open"), true);
  assert.match(api.getEl("ologPopList").innerHTML, /data-olog-entry-id="e1"/);
  assert.equal(api.getEl("ologPopForm").classList.contains("hidden"), false);
  assert.equal(api.getEl("ologPopLockedNote").classList.contains("hidden"), true);
  assert.equal(api.getEl("ologPopAddBtn").disabled, false);

  api.closeOutreachHistoryPopover();
  assert.equal(pop.classList.contains("open"), false);
  assert.equal(api.getActiveHistoryLeadId(), null);

  // Verify CSS actually hides .olog-pop-form.hidden and .olog-pop-locked-note.hidden
  const html = fs.readFileSync(path.resolve("outreach_lead_tracker.html"), "utf8");
  assert.match(
    html,
    /\.olog-pop-form\.hidden\s*,\s*\.olog-pop-locked-note\.hidden\s*\{\s*display:\s*none\s*;?\s*\}/
  );
});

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

  const s14 = api.buildDailyOutreachSeries(stats, "14d");
  assert.equal(s14.labels.length, 14);
  assert.equal(s14.labels[13], today);

  const s30 = api.buildDailyOutreachSeries(stats, "30d");
  assert.equal(s30.labels.length, 30);
  assert.equal(s30.labels[29], today);

  // Empty stats with "all" falls back to [today] with zeros
  api.setLeads([]);
  const emptyStats = api.computeOutreachStats(today);
  const sAllEmpty = api.buildDailyOutreachSeries(emptyStats, "all");
  assert.deepEqual(toPlain(sAllEmpty.labels), [today]);
  assert.deepEqual(toPlain(sAllEmpty.totals), [0]);
});

test("renderAnalytics updates Today's Touches KPI and Daily Breakdown Table even without Chart.js", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const yest = api.addDaysISO(today, -1);

  // Empty state renders friendly table placeholder and zero KPI
  api.setLeads([]);
  api.renderAnalytics();
  assert.equal(api.getEl("kpiTodayTouches").textContent, "0");
  assert.equal(api.getEl("kpiTodaySub").textContent, "0 1st · 0 FU · 0 Loom");
  assert.match(api.getEl("dailyOutreachTableBody").innerHTML, /No outreach logged yet/);

  // Populated state updates KPI and newest-first breakdown table
  api.setLeads([
    {
      id: "l1",
      date: yest,
      status: "Contacted second",
      outreachLog: [
        { id: "1", type: "first_touch", date: yest },
        { id: "2", type: "followup", date: today }
      ]
    },
    {
      id: "l2",
      date: today,
      status: "Loom sent",
      outreachLog: [
        { id: "3", type: "first_touch", date: today },
        { id: "4", type: "loom", date: today }
      ]
    }
  ]);

  api.setActiveTab("analytics");
  api.updateStats();

  assert.equal(api.getEl("kpiTodayTouches").textContent, "3");
  assert.equal(api.getEl("kpiTodaySub").textContent, "1 1st · 1 FU · 1 Loom");

  const tableHtml = api.getEl("dailyOutreachTableBody").innerHTML;
  const idxToday = tableHtml.indexOf(today);
  const idxYest = tableHtml.indexOf(yest);
  assert.ok(idxToday !== -1 && idxYest !== -1);
  assert.ok(idxToday < idxYest, "Newest date should appear first in breakdown table");
  assert.match(tableHtml, /class="is-today"/);
  assert.match(tableHtml, /<td>1<\/td><td>1<\/td><td>1<\/td><td>3<\/td>/);
});

test("renderAnalytics builds stacked dailyOutreach Chart.js instance and responds to range changes", () => {
  const api = loadTrackerContext();
  const createdConfigs = [];
  class MockChart {
    constructor(ctx, config) {
      this.ctx = ctx;
      this.config = config;
      this.destroyed = false;
      createdConfigs.push(config);
    }
    destroy() {
      this.destroyed = true;
    }
  }
  api.setChartCtor(MockChart);

  const today = api.getTodayISO();
  const twoDaysAgo = api.addDaysISO(today, -2);
  api.setLeads([
    {
      id: "l1",
      date: twoDaysAgo,
      status: "Loom sent",
      outreachLog: [
        { id: "1", type: "first_touch", date: twoDaysAgo },
        { id: "2", type: "loom", date: today }
      ]
    }
  ]);

  api.setOutreachRange("7d");
  api.renderAnalytics();

  const dailyInst = api.getChartInstances().dailyOutreach;
  const statusInst = api.getChartInstances().status;
  const funnelInst = api.getChartInstances().funnel;
  const timelineInst = api.getChartInstances().timeline;
  const channelInst = api.getChartInstances().channel;

  assert.ok(dailyInst);
  assert.ok(statusInst && funnelInst && timelineInst && channelInst);
  assert.equal(dailyInst.config.type, "bar");
  assert.equal(dailyInst.config.options.scales.x.stacked, true);
  assert.equal(dailyInst.config.options.scales.y.stacked, true);
  assert.equal(dailyInst.config.options.scales.y.ticks.precision, 0);
  assert.equal(dailyInst.config.options.scales.y.ticks.stepSize, undefined);
  assert.equal(dailyInst.config.data.labels.length, 7);
  assert.equal(dailyInst.config.data.datasets.length, 3);
  assert.equal(dailyInst.config.data.datasets[0].label, "First Touch");
  assert.equal(dailyInst.config.data.datasets[1].label, "Follow-up");
  assert.equal(dailyInst.config.data.datasets[2].label, "Loom Sent");
  assert.equal(dailyInst.config.data.datasets[0].data[4], 1);
  assert.equal(dailyInst.config.data.datasets[2].data[6], 1);

  // Clicking #outreachRangeGroup updates ONLY dailyOutreach without tearing down other charts
  const countBeforeRangeClick = createdConfigs.length;
  const rangeGroup = api.getEl("outreachRangeGroup");
  assert.ok(Array.isArray(rangeGroup._listeners.click) && rangeGroup._listeners.click.length > 0);
  rangeGroup._listeners.click[0]({
    target: {
      closest(sel) {
        if (sel === ".range-seg-btn[data-range]") return { dataset: { range: "all" } };
        return null;
      }
    }
  });

  assert.equal(api.getOutreachRange(), "all");
  assert.equal(dailyInst.destroyed, true);
  assert.equal(statusInst.destroyed, false);
  assert.equal(funnelInst.destroyed, false);
  assert.equal(timelineInst.destroyed, false);
  assert.equal(channelInst.destroyed, false);
  assert.equal(createdConfigs.length, countBeforeRangeClick + 1);
  assert.deepEqual(toPlain(api.getChartInstances().dailyOutreach.config.data.labels), [twoDaysAgo, today]);

  // Verify CSS min-width: 0 on .daily-chart-box and .daily-breakdown-wrap
  const html = fs.readFileSync(path.resolve("outreach_lead_tracker.html"), "utf8");
  assert.match(html, /\.chart-box\.daily-chart-box\s*\{[^}]*height:\s*270px\s*;[^}]*min-width:\s*0\s*;/);
  assert.match(html, /\.daily-breakdown-wrap\s*\{[^}]*min-width:\s*0\s*;/);
});

test("toggleTodayOutreach updates outreachLog, status, and followupDate and undoLastAction restores all three atomically", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const expectedNextFollowup = api.addDaysISO(today, 3);
  api.setLeads([
    {
      id: "l_undo",
      date: "2026-12-01",
      name: "Undo Target",
      status: "Not contacted",
      followupDate: "",
      outreachLog: []
    }
  ]);

  api.toggleTodayOutreach("l_undo", "first_touch");

  let lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 1);
  assert.equal(lead.outreachLog[0].type, "first_touch");
  assert.equal(lead.outreachLog[0].date, today);
  assert.equal(lead.status, "Contacted first");
  assert.equal(lead.followupDate, expectedNextFollowup);

  api.undoLastAction();

  lead = api.getLeads()[0];
  assert.deepEqual(toPlain(lead.outreachLog), []);
  assert.equal(lead.status, "Not contacted");
  assert.equal(lead.followupDate, "");
});

test("locked mode blocks outreach mutators and disables .olog-btn while keeping history button enabled", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  api.setLeads([
    {
      id: "l_locked_guard",
      date: "2026-12-01",
      name: "Locked Guard Lead",
      status: "Not contacted",
      followupDate: "",
      outreachLog: [
        { id: "e_keep", type: "first_touch", date: "2026-12-03", createdAt: "2026-12-03T10:00:00.000Z" }
      ]
    }
  ]);

  api.setLocked(true);

  // Mutators are blocked and leave outreachLog and status untouched
  api.toggleTodayOutreach("l_locked_guard", "loom");
  assert.equal(api.addOutreachEntry("l_locked_guard", "followup", today), false);
  assert.equal(api.removeOutreachEntry("l_locked_guard", "e_keep"), false);

  const lead = api.getLeads()[0];
  assert.equal(lead.outreachLog.length, 1);
  assert.equal(lead.outreachLog[0].id, "e_keep");
  assert.equal(lead.status, "Not contacted");

  // renderOutreachCell adds disabled to .olog-btn pills but keeps history trigger enabled
  const lockedHtml = api.renderOutreachCell(lead, new Set(["first_touch"]));
  const ologBtns = lockedHtml.match(/<button[^>]*data-olog-id="[^"]+"[^>]*>/g) || [];
  assert.equal(ologBtns.length, 3);
  for (const btnHtml of ologBtns) {
    assert.match(btnHtml, /\sdisabled(?:\s|>)/);
  }
  const histMatch = lockedHtml.match(/<button[^>]*data-olog-history-id="[^"]+"[^>]*>/);
  assert.ok(histMatch);
  assert.doesNotMatch(histMatch[0], /\sdisabled(?:\s|>)/);

  // Unlocking removes disabled from .olog-btn pills
  api.setLocked(false);
  const unlockedHtml = api.renderOutreachCell(lead, new Set(["first_touch"]));
  const unlockedBtns = unlockedHtml.match(/<button[^>]*data-olog-id="[^"]+"[^>]*>/g) || [];
  assert.equal(unlockedBtns.length, 3);
  for (const btnHtml of unlockedBtns) {
    assert.doesNotMatch(btnHtml, /\sdisabled(?:\s|>)/);
  }

  // Verify locked CSS rules exist for .olog-btn
  const html = fs.readFileSync(path.resolve("outreach_lead_tracker.html"), "utf8");
  assert.match(html, /\.olog-btn:disabled\s*,\s*body\.editing-locked\s+\.olog-btn\s*\{[^}]*opacity:\s*0\.55\s*;[^}]*cursor:\s*not-allowed\s*;/);
});

test("popovers are mutually exclusive across dataMenuBtn, rowColorPopover, and outreachHistoryPopover", () => {
  const api = loadTrackerContext();
  api.setLeads([
    {
      id: "l_pop",
      date: "2026-12-01",
      name: "Popover Lead",
      status: "Not contacted",
      outreachLog: []
    }
  ]);

  const anchor = {
    getBoundingClientRect: () => ({ top: 80, bottom: 104, left: 200, right: 240, width: 40, height: 24 })
  };
  const dataPopover = api.getEl("dataPopover");
  const dataMenuBtn = api.getEl("dataMenuBtn");
  const rowColorPopover = api.getEl("rowColorPopover");
  const historyPopover = api.getEl("outreachHistoryPopover");

  // Open data menu, then open rowColorPopover -> closes data menu
  dataMenuBtn._listeners.click[0]({ stopPropagation() {} });
  assert.equal(dataPopover.classList.contains("open"), true);

  api.openRowColorPopover("l_pop", anchor);
  assert.equal(rowColorPopover.classList.contains("open"), true);
  assert.equal(dataPopover.classList.contains("open"), false);

  // Open history popover -> closes rowColorPopover
  api.openOutreachHistoryPopover("l_pop", anchor);
  assert.equal(historyPopover.classList.contains("open"), true);
  assert.equal(rowColorPopover.classList.contains("open"), false);

  // Open data menu -> closes history popover
  dataMenuBtn._listeners.click[0]({ stopPropagation() {} });
  assert.equal(dataPopover.classList.contains("open"), true);
  assert.equal(historyPopover.classList.contains("open"), false);
});

test("parseOutreachLogFromCsv requires exact type@date pair and computeOutreachStats validates ISO dates", () => {
  const api = loadTrackerContext();
  assert.deepEqual(
    toPlain(api.parseOutreachLogFromCsv("first_touch@2026-12-01@extra; followup@2026-12-02").map((e) => ({ type: e.type, date: e.date }))),
    [{ type: "followup", date: "2026-12-02" }]
  );

  const today = api.getTodayISO();
  api.setLeads([
    {
      id: "l_dates",
      outreachLog: [
        { id: "bad", type: "first_touch", date: "not-a-date" },
        { id: "ok", type: "loom", date: today }
      ]
    }
  ]);
  const stats = api.computeOutreachStats(today);
  assert.deepEqual(toPlain(stats.sortedDates), [today]);
  assert.equal(stats.todayCounts.total, 1);
  assert.equal(stats.todayCounts.loom, 1);
});

test("normalizeOutreachLog defaults replied to false and preserves boolean true", () => {
  const api = loadTrackerContext();
  const res = api.normalizeOutreachLog([
    { id: "e1", type: "first_touch", date: "2026-12-01" },
    { id: "e2", type: "followup", date: "2026-12-03", replied: true },
    { id: "e3", type: "loom", date: "2026-12-05", replied: false }
  ]);
  assert.equal(res[0].replied, false);
  assert.equal(res[1].replied, true);
  assert.equal(res[2].replied, false);
});

test("toggleLatestOutreachReply works for past and today entries and supports Undo", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const past = api.addDaysISO(today, -5);
  api.setLeads([
    {
      id: "l_rep",
      name: "Reply Target",
      status: "Contacted second",
      outreachLog: [
        { id: "e_old", type: "followup", date: past, createdAt: "2026-12-01T10:00:00.000Z", replied: false },
        { id: "e_new", type: "followup", date: today, createdAt: "2026-12-06T10:00:00.000Z", replied: false },
        { id: "e_ft", type: "first_touch", date: past, createdAt: "2026-12-01T08:00:00.000Z", replied: false }
      ]
    }
  ]);

  // Works for past entry not sent today
  assert.equal(api.toggleLatestOutreachReply("l_rep", "first_touch"), true);
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e_ft").replied, true);

  // Picks newest entry when multiple exist for the same type
  assert.equal(api.toggleLatestOutreachReply("l_rep", "followup"), true);
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e_new").replied, true);
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e_old").replied, false);

  // Undo reverts latest reply toggle cleanly
  api.undoLastAction();
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e_new").replied, false);
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e_ft").replied, true);

  // Returns false when type has no entries
  assert.equal(api.toggleLatestOutreachReply("l_rep", "loom"), false);
});

test("toggleOutreachEntryReply toggles specific entry by id and addOutreachEntry accepts replied flag", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const past = api.addDaysISO(today, -4);
  api.setLeads([
    {
      id: "l_ent",
      name: "Entry Lead",
      status: "Contacted first",
      outreachLog: [
        { id: "e1", type: "first_touch", date: past, replied: false }
      ]
    }
  ]);

  assert.equal(api.toggleOutreachEntryReply("l_ent", "missing"), false);
  assert.equal(api.toggleOutreachEntryReply("l_ent", "e1"), true);
  assert.equal(api.getLeads()[0].outreachLog[0].replied, true);

  assert.equal(api.toggleOutreachEntryReply("l_ent", "e1"), true);
  assert.equal(api.getLeads()[0].outreachLog[0].replied, false);

  assert.equal(api.addOutreachEntry("l_ent", "loom", past, true), true);
  const added = api.getLeads()[0].outreachLog[1];
  assert.equal(added.type, "loom");
  assert.equal(added.replied, true);
});

test("computeOutreachStats computes per-type, overall, and unique-lead reply rates and dailyReplyMap", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const yest = api.addDaysISO(today, -1);
  api.setLeads([
    {
      id: "l1",
      name: "One",
      outreachLog: [
        { id: "a", type: "first_touch", date: yest, replied: true },
        { id: "b", type: "followup", date: today, replied: false }
      ]
    },
    {
      id: "l2",
      name: "Two",
      outreachLog: [
        { id: "c", type: "first_touch", date: yest, replied: false },
        { id: "d", type: "loom", date: today, replied: true }
      ]
    },
    {
      id: "l3",
      name: "Three",
      outreachLog: []
    }
  ]);

  const stats = api.computeOutreachStats(today);
  assert.deepEqual(toPlain(stats.replyTotals.first_touch), { sent: 2, replied: 1, rate: 50 });
  assert.deepEqual(toPlain(stats.replyTotals.followup), { sent: 1, replied: 0, rate: 0 });
  assert.deepEqual(toPlain(stats.replyTotals.loom), { sent: 1, replied: 1, rate: 100 });
  assert.deepEqual(toPlain(stats.replyTotals.total), { sent: 4, replied: 2, rate: 50 });
  assert.deepEqual(toPlain(stats.leadReplyStats), { contacted: 2, replied: 2, rate: 100 });
  assert.equal(stats.dailyReplyMap[yest].total, 1);
  assert.equal(stats.dailyReplyMap[today].total, 1);
  assert.equal(stats.repliedLeadIds.has("l1"), true);
  assert.equal(stats.repliedLeadIds.has("l2"), true);
  assert.equal(stats.repliedLeadIds.has("l3"), false);

  // REPLIED filter returns only leads with any reply
  api.setOutreachFilter("REPLIED");
  assert.deepEqual(api.getFilteredLeads(stats).map((l) => l.id), ["l1", "l2"]);

  // updateStats updates Today bar reply pill
  api.updateStats(stats);
  assert.equal(api.getEl("todayRepliedCount").textContent, "2");
  assert.equal(api.getEl("todayReplyRate").textContent, "50%");
});

test("renderOutreachCell renders paired reply toggles, handles handleActionClick, and respects lock mode", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const past = api.addDaysISO(today, -3);
  api.setLeads([
    {
      id: "l_pair",
      name: "Pair Lead",
      status: "Contacted first",
      outreachLog: [
        { id: "e1", type: "first_touch", date: past, replied: true },
        { id: "e2", type: "followup", date: today, replied: false }
      ]
    }
  ]);

  const stats = api.computeOutreachStats(today);
  const html = api.renderOutreachCell(
    api.getLeads()[0],
    stats.todayByLeadId.get("l_pair"),
    stats.latestByLeadId.get("l_pair"),
    stats.typeCountsByLeadId.get("l_pair")
  );
  // Two logged types get reply toggle buttons; unlogged loom does not
  assert.match(html, /data-olog-reply-type="first_touch"/);
  assert.match(html, /olog-reply-btn is-replied/);
  assert.match(html, /data-olog-reply-type="followup"/);
  assert.doesNotMatch(html, /data-olog-reply-type="loom"/);
  assert.match(html, /olog-btn has-sent/);

  // Delegated click toggles reply
  api.handleActionClick({
    target: {
      closest(sel) {
        if (sel === "[data-olog-reply-id]") {
          return { dataset: { ologReplyId: "l_pair", ologReplyType: "followup" } };
        }
        return null;
      }
    }
  });
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e2").replied, true);

  // Locked mode blocks mutators and disables reply buttons
  api.setLocked(true);
  assert.equal(api.toggleOutreachEntryReply("l_pair", "e1"), false);
  assert.equal(api.toggleLatestOutreachReply("l_pair", "first_touch"), false);
  assert.equal(api.getLeads()[0].outreachLog.find((e) => e.id === "e1").replied, true);

  const lockedHtml = api.renderOutreachCell(api.getLeads()[0], stats.todayByLeadId.get("l_pair"));
  const replyBtns = lockedHtml.match(/<button[^>]*data-olog-reply-id="[^"]+"[^>]*>/g) || [];
  assert.equal(replyBtns.length, 2);
  for (const btn of replyBtns) {
    assert.match(btn, /\sdisabled(?:\s|>)/);
  }
});

test("outreach history popover shows per-entry reply controls and read-only badge when locked", () => {
  const api = loadTrackerContext();
  api.setLeads([
    {
      id: "l_pop_rep",
      name: "Popover Reply Lead",
      outreachLog: [
        { id: "e1", type: "first_touch", date: "2026-12-01", replied: true },
        { id: "e2", type: "followup", date: "2026-12-05", replied: false }
      ]
    }
  ]);

  api.openOutreachHistoryPopover("l_pop_rep");
  const listHtml = api.getEl("ologPopList").innerHTML;
  assert.match(listHtml, /data-olog-reply-entry-id="e1"/);
  assert.match(listHtml, /data-olog-reply-entry-id="e2"/);
  assert.match(listHtml, /olog-pop-reply-btn is-replied/);
  assert.equal(api.getEl("ologPopReplied").checked, false);
  assert.equal(api.getEl("ologPopReplied").disabled, false);

  api.setLocked(true);
  const lockedListHtml = api.getEl("ologPopList").innerHTML;
  assert.doesNotMatch(lockedListHtml, /data-olog-reply-entry-id=/);
  assert.match(lockedListHtml, /olog-pop-reply-badge is-replied/);
  assert.equal(api.getEl("ologPopReplied").disabled, true);
});

test("CSV outreach log round-trips replied flag and preserves legacy format", () => {
  const api = loadTrackerContext();
  const formatted = api.formatOutreachLogForCsv([
    { id: "1", type: "first_touch", date: "2026-12-01", replied: true },
    { id: "2", type: "followup", date: "2026-12-04", replied: false },
    { id: "3", type: "loom", date: "2026-12-06", replied: true }
  ]);
  assert.equal(formatted, "first_touch@2026-12-01:replied; followup@2026-12-04; loom@2026-12-06:replied");

  const parsed = api.parseOutreachLogFromCsv(formatted);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].replied, true);
  assert.equal(parsed[1].replied, false);
  assert.equal(parsed[2].replied, true);
  assert.equal(parsed[0].date, "2026-12-01");
  assert.equal(parsed[2].date, "2026-12-06");

  // Malformed entries still rejected
  const bad = api.parseOutreachLogFromCsv("first_touch@2026-12-01:replied@extra; loom@bad:replied; followup@2026-12-05:replied");
  assert.equal(bad.length, 1);
  assert.equal(bad[0].type, "followup");
  assert.equal(bad[0].replied, true);
});

test("renderAnalytics updates Reply Rate KPI, breakdown bars, daily Replied column, and replyRate Chart", () => {
  const api = loadTrackerContext();
  class MockChart {
    constructor(ctx, config) {
      this.ctx = ctx;
      this.config = config;
      this.destroyed = false;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  api.setChartCtor(MockChart);

  const today = api.getTodayISO();
  const yest = api.addDaysISO(today, -1);
  api.setLeads([
    {
      id: "l1",
      date: yest,
      status: "Contacted second",
      outreachLog: [
        { id: "1", type: "first_touch", date: yest, replied: true },
        { id: "2", type: "followup", date: today, replied: false }
      ]
    },
    {
      id: "l2",
      date: today,
      status: "Loom sent",
      outreachLog: [
        { id: "3", type: "first_touch", date: today, replied: false },
        { id: "4", type: "loom", date: today, replied: true }
      ]
    }
  ]);

  api.renderAnalytics();
  assert.equal(api.getEl("kpiReplyRate").textContent, "50%");
  assert.equal(api.getEl("kpiReplySub").textContent, "2 of 4 msgs · 2/2 leads");
  assert.match(api.getEl("replyRateBars").innerHTML, /First Touch/);
  assert.match(api.getEl("replyRateBars").innerHTML, /Unique Leads Replied/);
  assert.match(api.getEl("dailyOutreachTableBody").innerHTML, /class="is-reply-positive">1<\/td>/);

  const replyChart = api.getChartInstances().replyRate;
  assert.ok(replyChart);
  assert.equal(replyChart.config.type, "bar");
  assert.deepEqual(toPlain(replyChart.config.data.datasets[0].data), [2, 1, 1]);
  assert.deepEqual(toPlain(replyChart.config.data.datasets[1].data), [1, 0, 1]);
});

test("single-row status, followup bump, and outreach updates patch row in place without rebuilding tbody", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  const expectedAutoFollowup = api.addDaysISO(today, 3);
  api.setLeads([
    {
      id: "l_stay",
      date: today,
      name: "Stay Put",
      status: "Not contacted",
      followupDate: "",
      rowColor: "",
      outreachLog: []
    }
  ]);

  const statusSel = { value: "Not contacted", className: "status-select status-not-contacted" };
  const followupInput = { value: "" };
  const dateWrap = { className: "date-wrap" };
  const outreachCell = { outerHTML: '<div class="outreach-cell">old</div>' };
  const colorBtn = { outerHTML: '<button data-color-lead-id="l_stay"></button>' };
  const fakeRow = {
    dataset: { rowId: "l_stay" },
    className: "",
    querySelector(sel) {
      if (sel === 'select[data-field="status"]') return statusSel;
      if (sel === 'input[data-field="followupDate"]') return followupInput;
      if (sel === ".date-wrap") return dateWrap;
      if (sel === ".outreach-cell") return outreachCell;
      if (sel === "[data-color-lead-id]") return colorBtn;
      return null;
    }
  };
  const tbody = api.getEl("leadsTableBody");
  tbody.innerHTML = "SENTINEL_UNTOUCHED";
  tbody.querySelectorAll = (sel) => (sel === "[data-row-id]" ? [fakeRow] : []);

  // Status change triggering AUTO_FOLLOWUP_STATUSES must NOT wipe tbody.innerHTML
  api.handleFieldChange({
    target: { dataset: { id: "l_stay", field: "status" }, value: "Contacted first" }
  });
  assert.equal(tbody.innerHTML, "SENTINEL_UNTOUCHED");
  assert.equal(api.getLeads()[0].status, "Contacted first");
  assert.equal(api.getLeads()[0].followupDate, expectedAutoFollowup);
  assert.equal(statusSel.value, "Contacted first");
  assert.equal(statusSel.className, "status-select status-contacted-first");
  assert.equal(followupInput.value, expectedAutoFollowup);

  // Outreach toggle must NOT wipe tbody.innerHTML and updates .outreach-cell in place
  api.toggleTodayOutreach("l_stay", "first_touch");
  assert.equal(tbody.innerHTML, "SENTINEL_UNTOUCHED");
  assert.match(outreachCell.outerHTML, /olog-btn is-done/);
  assert.equal(api.getEl("todayFirstCount").textContent, "1");

  // Follow-up bump must NOT wipe tbody.innerHTML
  const plus7 = api.addDaysISO(today, 7);
  api.bumpFollowup("l_stay", 7);
  assert.equal(tbody.innerHTML, "SENTINEL_UNTOUCHED");
  assert.equal(followupInput.value, plus7);
});

test("renderTable preserves scrollY and tableScrollLeft when re-rendering without focusLeadId", () => {
  const api = loadTrackerContext();
  const today = api.getTodayISO();
  api.setLeads([
    { id: "l1", date: today, name: "Row 1", status: "Not contacted", outreachLog: [] }
  ]);
  const tableScroll = api.getEl(".table-scroll");
  tableScroll.scrollLeft = 240;

  let restored = null;
  const win = api.getWin();
  win.scrollX = 0;
  win.scrollY = 1480;
  win.scrollTo = (arg) => { restored = arg; };

  const html = fs.readFileSync(path.resolve("outreach_lead_tracker.html"), "utf8");
  assert.match(html, /\.table-scroll\s*\{[^}]*overflow-anchor:\s*none\s*;/);
  assert.match(html, /#leadsTableBody[\s\S]*overflow-anchor:\s*none\s*;/);
  assert.match(html, /function patchLeadRowUI\(/);
  assert.match(html, /function restoreWindowScroll\(/);

  api.renderTable();
  assert.equal(tableScroll.scrollLeft, 240);
  assert.deepEqual(toPlain(restored), { top: 1480, left: 0, behavior: "instant" });
});
