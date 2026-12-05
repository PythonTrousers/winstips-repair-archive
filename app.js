(() => {
  "use strict";

  const PAGE_SIZE = 20;

  const TABS = {
    tips: {
      label: "Repair Tips",
      subtitle: "221k TV, VCR, projection/LCD/plasma, monitor, audio, and vintage electronics fault symptoms & fixes (KDTV)",
      placeholder: "Search symptoms, fixes, models, notes…",
      source: "kdtv",
      filters: true,
      unit: "matching tips",
      total: 221206,
      emptyLabel: "repair tips",
      examples: ["flyback", '"no power"', "27F53"],
    },
    ecg: {
      label: "Part Cross-Ref (ECG)",
      subtitle: "Look up obsolete transistors, diodes, and ICs (Philips ECG)",
      placeholder: "Search ECG part number, transistor, diode, or IC…",
      source: "ref",
      filters: false,
      unit: "matching ECG cross-refs",
      total: 305760,
      emptyLabel: "ECG cross-refs",
      examples: ["2SC1815", "1N4007", "2SC"],
    },
    sams: {
      label: "Sams Manuals",
      subtitle: "Find the Sams Photofact folder number for a model/chassis",
      placeholder: "Search model, chassis, brand, or Sams folder…",
      source: "ref",
      filters: false,
      unit: "matching Sams entries",
      total: 213257,
      emptyLabel: "Sams entries",
      examples: ["27F53", "CH61", "RCA"],
    },
    simto: {
      label: "Similar Models (SimTo)",
      subtitle: "Find sibling models sharing the same chassis or power supply",
      placeholder: "Search model, chassis, brand, or power group…",
      source: "ref",
      filters: false,
      unit: "matching model groups",
      total: 25223,
      emptyLabel: "model groups",
      examples: ["13A10", "KV-27", "SHARP"],
    },
  };

  const els = {
    form: document.getElementById("search-form"),
    q: document.getElementById("q"),
    brand: document.getElementById("brand"),
    type: document.getElementById("type"),
    filterRow: document.getElementById("filter-row"),
    clear: document.getElementById("clear"),
    tabs: [...document.querySelectorAll(".tab")],
    subtitle: document.getElementById("tab-subtitle"),
    status: document.getElementById("status"),
    summary: document.getElementById("summary"),
    results: document.getElementById("results"),
    pager: document.getElementById("pager"),
    prev: document.getElementById("prev"),
    next: document.getElementById("next"),
    pageLabel: document.getElementById("page-label"),
  };

  const state = {
    tab: "tips",
    q: "",
    brand: "",
    type: "",
    page: 1,
    total: 0,
    pages: 1,
    busy: false,
    kdtv: null,
    kdtvWorker: null,
    ref: null,
    refWorker: null,
    refPromise: null,
  };

  let debounceTimer = 0;
  let requestSeq = 0;

  function displayCount(value) {
    return value >= 1001 ? "1,000+" : value.toLocaleString();
  }

  function pagesFor(total) {
    const visible = total >= 1001 ? 1000 : total;
    return Math.max(1, Math.ceil(visible / PAGE_SIZE));
  }

  const money = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });

  function moneyFromAccess(value) {
    if (value === null || value === undefined || value === "") return "—";
    const n = Number(value);
    return Number.isFinite(n) ? money.format(n / 10000) : String(value);
  }

  function setStatus(text, isError = false) {
    els.status.textContent = text;
    els.status.classList.toggle("error", isError);
    document.body.dataset.status = isError ? "error" : text ? "working" : "ready";
  }

  function setBusy(busy) {
    state.busy = busy;
    els.form.querySelector(".primary").disabled = busy;
    els.prev.disabled = busy || state.page <= 1;
    els.next.disabled = busy || state.page >= state.pages;
  }

  // Universal FTS5 query builder. Every term is quoted so model/part
  // punctuation and FTS operators can never become syntax. Terms of two or
  // more characters get an automatic prefix match; one-character terms stay
  // exact to avoid huge prefix scans.
  function buildFtsQuery(rawInput) {
    const raw = String(rawInput || "");
    const pieces = [];
    let index = 0;

    while (index < raw.length) {
      if (raw[index] === '"') {
        const close = raw.indexOf('"', index + 1);
        const end = close === -1 ? raw.length : close;
        const phrase = raw.slice(index + 1, end).replace(/"/g, " ").trim();
        if (/[A-Za-z0-9]/.test(phrase)) pieces.push({ type: "phrase", value: phrase });
        index = close === -1 ? raw.length : close + 1;
      } else {
        let next = raw.indexOf('"', index);
        if (next === -1) next = raw.length;
        const segment = raw.slice(index, next);
        for (const token of segment.match(/[A-Za-z0-9]+/g) || []) {
          if (token === "OR") pieces.push({ type: "or" });
          else pieces.push({ type: "term", value: token });
        }
        index = next;
      }
    }

    const terms = [];
    let pendingOr = false;
    for (const piece of pieces) {
      if (piece.type === "or") {
        if (terms.length) pendingOr = true;
        continue;
      }
      terms.push({ ...piece, useOr: pendingOr && terms.length > 0 });
      pendingOr = false;
    }
    if (!terms.length) return "";

    return terms.map((term, position) => {
      const joiner = position === 0 ? "" : term.useOr ? " OR " : " AND ";
      if (term.type === "phrase") {
        return `${joiner}"${term.value.replace(/"/g, " ")}"`;
      }
      const prefix = term.value.length >= 2 ? "*" : "";
      return `${joiner}"${term.value}"${prefix}`;
    }).join("");
  }

  function currentFilters() {
    return {
      q: els.q.value.trim(),
      brand: els.brand.value,
      type: els.type.value,
    };
  }

  function activeConfig() {
    return TABS[state.tab] || TABS.tips;
  }

  function readUrl() {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get("tab") || "tips";
    state.tab = TABS[requestedTab] ? requestedTab : "tips";
    els.q.value = params.get("q") || "";
    els.brand.value = state.tab === "tips" ? (params.get("brand") || "") : "";
    els.type.value = state.tab === "tips" ? (params.get("type") || "") : "";
    const page = Number.parseInt(params.get("page") || "1", 10);
    state.page = Number.isFinite(page) && page > 0 ? page : 1;
    applyTabUi();
  }

  function writeUrl() {
    const params = new URLSearchParams();
    if (state.tab !== "tips") params.set("tab", state.tab);
    const f = currentFilters();
    if (f.q) params.set("q", f.q);
    if (state.tab === "tips" && f.brand) params.set("brand", f.brand);
    if (state.tab === "tips" && f.type) params.set("type", f.type);
    if (state.page > 1) params.set("page", String(state.page));
    const query = params.toString();
    const next = `${window.location.pathname}${query ? `?${query}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, "", next);
    }
  }

  function applyTabUi() {
    const cfg = activeConfig();
    for (const button of els.tabs) {
      const selected = button.dataset.tab === state.tab;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-selected", String(selected));
    }
    els.subtitle.textContent = cfg.subtitle;
    els.q.placeholder = cfg.placeholder;
    els.filterRow.hidden = !cfg.filters;
    document.body.dataset.tab = state.tab;
  }

  async function createDb(configPath) {
    if (typeof createDbWorker !== "function") {
      throw new Error("sql.js-httpvfs failed to load.");
    }
    const workerUrl = new URL("vendor/sqlite.worker.js", window.location.href).toString();
    const wasmUrl = new URL("vendor/sql-wasm.wasm", window.location.href).toString();
    const configUrl = new URL(configPath, window.location.href).toString();
    return createDbWorker([{ from: "jsonconfig", configUrl }], workerUrl, wasmUrl);
  }

  async function ensureRef() {
    if (state.ref) return state.ref;
    if (!state.refPromise) {
      setStatus("Loading reference index…");
      state.refPromise = createDb("db/ref_config.json")
        .then(({ db, worker }) => {
          state.ref = db;
          state.refWorker = worker;
          return db;
        })
        .catch((error) => {
          state.refPromise = null;
          throw error;
        });
    }
    return state.refPromise;
  }

  function option(value, label) {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = label;
    return item;
  }

  async function populateFilters() {
    const brands = await state.kdtv.query(
      "SELECT DISTINCT MANU FROM kdtv WHERE MANU <> '' ORDER BY MANU COLLATE NOCASE"
    );
    for (const row of brands) els.brand.append(option(row.MANU, row.MANU));
    const types = await state.kdtv.query(
      "SELECT DISTINCT TYPE FROM kdtv WHERE TYPE <> '' ORDER BY TYPE COLLATE NOCASE"
    );
    for (const row of types) els.type.append(option(row.TYPE, row.TYPE));
  }

  function makeBadge(text, className = "") {
    const badge = document.createElement("span");
    badge.className = `badge ${className}`.trim();
    badge.textContent = text;
    return badge;
  }

  function detailSection(label, text) {
    const wrap = document.createElement("div");
    wrap.className = "detail";
    const heading = document.createElement("h3");
    heading.textContent = label;
    const body = document.createElement("p");
    body.textContent = text || "—";
    wrap.append(heading, body);
    return wrap;
  }

  function makeArticle({ title, badges = [], problem, details = [], copyText }) {
    const article = document.createElement("article");
    article.className = "result";
    const top = document.createElement("div");
    top.className = "result-top";
    const heading = document.createElement("h2");
    heading.textContent = title;
    top.append(heading);
    for (const badge of badges) {
      if (badge && badge.text) top.append(makeBadge(badge.text, badge.className || ""));
    }
    const problemText = document.createElement("p");
    problemText.className = "problem";
    problemText.textContent = problem || "No summary text.";

    const detailsEl = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Details";
    const grid = document.createElement("div");
    grid.className = "detail-grid";
    for (const [label, text] of details) grid.append(detailSection(label, text));
    detailsEl.append(summary, grid);

    const actions = document.createElement("div");
    actions.className = "result-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy";
    copy.textContent = "Copy";
    copy.addEventListener("click", () => copyText(copyText, copy));
    actions.append(copy);

    article.append(top, problemText, detailsEl, actions);
    return article;
  }

  function renderEmptyPrompt(tab) {
    const cfg = TABS[tab];
    state.page = 1;
    state.total = cfg.total;
    state.pages = 1;
    els.results.replaceChildren();

    const panel = document.createElement("div");
    panel.className = "empty-prompt";
    const heading = document.createElement("h2");
    heading.textContent = `Search ${cfg.label}`;
    const copy = document.createElement("p");
    copy.textContent = `${cfg.total.toLocaleString()} ${cfg.emptyLabel} available. Enter a part number, model, or symptom above, or try an example:`;
    const examples = document.createElement("div");
    examples.className = "examples";
    const label = document.createElement("span");
    label.textContent = "Examples:";
    examples.append(label);
    for (const example of cfg.examples) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "example";
      button.textContent = example;
      button.addEventListener("click", () => {
        els.q.value = example;
        state.page = 1;
        runSearch();
      });
      examples.append(button);
    }
    panel.append(heading, copy, examples);
    els.results.append(panel);

    els.summary.textContent = `${cfg.total.toLocaleString()} ${cfg.emptyLabel} available`;
    els.pager.hidden = true;
    setStatus("");
    document.body.dataset.total = String(cfg.total);
    document.body.dataset.page = "1";
    window.__WINSTIPS__ = { ready: true, tab, total: cfg.total, page: 1, q: "" };
  }

  function formatTip(row) {
    const lines = [
      `${row.MANU || "Unknown brand"}${row.MODEL ? ` ${row.MODEL}` : ""}`,
      `Type: ${row.TYPE || "Unknown"}`,
      `Symptom: ${row.PROBLEM || "—"}`,
      `Solution: ${row.FixALL || "—"}`,
    ];
    if (row.INFO) lines.push(`Notes: ${row.INFO}`);
    lines.push(`WinSTIPS RecordID: ${row.RecordID}`);
    if (row.TipSer) lines.push(`TipSer: ${row.TipSer}`);
    return lines.join("\n");
  }

  async function copyText(text, button) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      try { ok = document.execCommand("copy"); } finally { area.remove(); }
    }
    button.textContent = ok ? "Copied" : "Copy failed";
    button.classList.toggle("copied", ok);
    window.setTimeout(() => {
      button.textContent = "Copy";
      button.classList.remove("copied");
    }, 1800);
  }

  async function queryTips(q, brand, type) {
    const fts = buildFtsQuery(q);
    if (q.trim() && !fts) return { total: 0, pages: 1, page: 1, rows: [] };
    const from = fts ? "kdtv_fts JOIN kdtv k ON k.RecordID = kdtv_fts.rowid" : "kdtv k";
    const where = [];
    const params = [];
    if (fts) { where.push("kdtv_fts MATCH ?"); params.push(fts); }
    if (brand) { where.push("k.MANU = ?"); params.push(brand); }
    if (type) { where.push("k.TYPE = ?"); params.push(type); }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = fts && !brand && !type
      ? await state.kdtv.query(
          "SELECT count(*) AS n FROM (SELECT 1 FROM kdtv_fts WHERE kdtv_fts MATCH ? LIMIT 1001)",
          [fts]
        )
      : await state.kdtv.query(
          `SELECT count(*) AS n FROM (SELECT 1 FROM ${from} ${whereSql} LIMIT 1001)`,
          params
        );
    const total = Number(count[0]?.n || 0);
    const pages = pagesFor(total);
    const page = Math.min(state.page, pages);
    const rows = await state.kdtv.query(
      `SELECT k.RecordID, k.FLAG, k.SN, k.TipSer, k.MANU, k.MODEL, k.TYPE,
              k.PROBLEM, k.FixALL, k.INFO
       FROM ${from} ${whereSql}
       ${fts ? "ORDER BY kdtv_fts.rank" : "ORDER BY k.RecordID"}
       LIMIT ? OFFSET ?`,
      [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE]
    );
    return { total, pages, page, rows };
  }

  async function queryEcg(q) {
    const fts = buildFtsQuery(q);
    if (!q.trim()) return { total: 0, pages: 1, page: 1, rows: [] };
    if (!fts) return { total: 0, pages: 1, page: 1, rows: [] };

    const cte = `
      WITH matched AS (
        SELECT rowid AS rid
        FROM ecgmain_fts
        WHERE ecgmain_fts MATCH ?
        UNION
        SELECT m.rowid AS rid
        FROM ecgname_fts
        JOIN ECGMAIN m ON m.ECGName_ID = ecgname_fts.rowid
        WHERE ecgname_fts MATCH ?
      )`;
    const count = await state.ref.query(
      `${cte} SELECT count(*) AS n FROM (SELECT 1 FROM matched LIMIT 1001)`,
      [fts, fts]
    );
    const total = Number(count[0]?.n || 0);
    const pages = pagesFor(total);
    const page = Math.min(state.page, pages);

    // Fetch only the visible page of matching ECGMAIN rowids first.
    const idRows = await state.ref.query(
      `${cte} SELECT rid FROM matched LIMIT ? OFFSET ?`,
      [fts, fts, PAGE_SIZE, (page - 1) * PAGE_SIZE]
    );
    const ids = idRows.map((row) => row.rid).filter((id) => id !== null && id !== undefined);
    if (!ids.length) return { total, pages, page, rows: [] };

    // Join the two detail tables only for the 20 visible rows.
    const placeholders = ids.map(() => "?").join(",");
    const rows = await state.ref.query(
      `SELECT m.rowid AS ECGMainID, e.ID AS ECGNameID, e.ECG,
              m.sub AS sub, m.CaseName_ID AS CaseName_ID,
              m.ECGNote_ID AS ECGNote_ID, m.ECGDESC_ID AS ECGDESC_ID
       FROM ECGMAIN m
       LEFT JOIN ECGNAME e ON e.ID = m.ECGName_ID
       WHERE m.rowid IN (${placeholders})
       ORDER BY m.rowid`,
      ids
    );
    return { total, pages, page, rows };
  }

  async function querySams(q) {
    const fts = buildFtsQuery(q);
    if (q.trim() && !fts) return { total: 0, pages: 1, page: 1, rows: [] };
    const from = fts
      ? 'samsindex_fts JOIN "dbo_2001Index" d ON d.ID = samsindex_fts.rowid'
      : '"dbo_2001Index" d';
    const whereSql = fts ? "WHERE samsindex_fts MATCH ?" : "";
    const params = fts ? [fts] : [];
    // Count from the FTS index alone; joining the wide table just to count
    // would make the browser fetch far more pages than necessary.
    const count = fts
      ? await state.ref.query(
          "SELECT count(*) AS n FROM (SELECT 1 FROM samsindex_fts WHERE samsindex_fts MATCH ? LIMIT 1001)",
          [fts]
        )
      : await state.ref.query('SELECT count(*) AS n FROM (SELECT 1 FROM "dbo_2001Index" LIMIT 1001)');
    const total = Number(count[0]?.n || 0);
    const pages = pagesFor(total);
    const page = Math.min(state.page, pages);
    const rows = await state.ref.query(
      `SELECT d.ID, d.SamsID, d.Brand, d.Model, d.Comment,
              d.PhotoFactFlag, d.EFactFlag, d.CopyServiceFlag,
              d.Price, d.Price1, d.BookFlag
       FROM ${from} ${whereSql}
       ${fts ? "ORDER BY samsindex_fts.rank" : "ORDER BY d.ID"}
       LIMIT ? OFFSET ?`,
      [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE]
    );
    return { total, pages, page, rows };
  }

  async function querySimto(q) {
    const fts = buildFtsQuery(q);
    if (q.trim() && !fts) return { total: 0, pages: 1, page: 1, rows: [] };
    const from = fts
      ? "pwrgrp_fts JOIN PwrGrp p ON p.rowid = pwrgrp_fts.rowid"
      : "PwrGrp p";
    const whereSql = fts ? "WHERE pwrgrp_fts MATCH ?" : "";
    const params = fts ? [fts] : [];
    const count = fts
      ? await state.ref.query(
          "SELECT count(*) AS n FROM (SELECT 1 FROM pwrgrp_fts WHERE pwrgrp_fts MATCH ? LIMIT 1001)",
          [fts]
        )
      : await state.ref.query("SELECT count(*) AS n FROM (SELECT 1 FROM PwrGrp LIMIT 1001)");
    const total = Number(count[0]?.n || 0);
    const pages = pagesFor(total);
    const page = Math.min(state.page, pages);
    const rows = await state.ref.query(
      `SELECT p.grpRoot, p.grpMANU, p.grpMOD, p.grpTYPE
       FROM ${from} ${whereSql}
       ${fts ? "ORDER BY pwrgrp_fts.rank" : "ORDER BY p.rowid"}
       LIMIT ? OFFSET ?`,
      [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE]
    );
    return { total, pages, page, rows };
  }

  function renderTips(rows) {
    for (const row of rows) {
      els.results.append(makeArticle({
        title: `${row.MANU || "Unknown brand"}${row.MODEL ? ` ${row.MODEL}` : ""}`,
        badges: [
          { text: row.TYPE || "UNKNOWN", className: "type" },
          row.FLAG ? { text: `FLAG ${row.FLAG}`, className: "id" } : null,
          { text: `#${row.RecordID}`, className: "id" },
        ],
        problem: row.PROBLEM,
        details: [
          ["Symptom", row.PROBLEM],
          ["Repair / solution", row.FixALL],
          ["Notes", row.INFO],
          ["Tip metadata", `RecordID ${row.RecordID}${row.TipSer ? ` · TipSer ${row.TipSer}` : ""}`],
        ],
        copyText: formatTip(row),
      }));
    }
  }

  function renderEcg(rows) {
    for (const row of rows) {
      els.results.append(makeArticle({
        title: `ECG ${row.ECG || "—"}`,
        badges: [
          { text: `cross-ref ${row.sub || "—"}`, className: "type" },
          { text: `ECGName #${row.ECGNameID}`, className: "id" },
          { text: `ECGMain #${row.ECGMainID}`, className: "id" },
        ],
        problem: `Cross-reference ${row.sub || "—"} for ECG ${row.ECG || "—"}.`,
        details: [
          ["ECG code", row.ECG],
          ["Sub / cross-reference", row.sub],
          ["Linked IDs", `CaseName ${row.CaseName_ID} · ECGNote ${row.ECGNote_ID} · ECGDESC ${row.ECGDESC_ID}`],
        ],
        copyText: `ECG ${row.ECG || "—"}\nCross-ref: ${row.sub || "—"}\nECGName ID: ${row.ECGNameID}\nECGMain ID: ${row.ECGMainID}`,
      }));
    }
  }

  function renderSams(rows) {
    for (const row of rows) {
      const title = `${row.Brand || "Unknown brand"}${row.Model ? ` ${row.Model}` : ""}`;
      const flags = [row.PhotoFactFlag, row.EFactFlag, row.CopyServiceFlag].filter(Boolean).join(" / ");
      els.results.append(makeArticle({
        title,
        badges: [
          { text: `Sams ${row.SamsID || "—"}`, className: "type" },
          flags ? { text: flags, className: "id" } : null,
          row.BookFlag ? { text: `Book ${row.BookFlag}`, className: "id" } : null,
        ],
        problem: row.Comment || `Sams Photofact folder ${row.SamsID || "—"}`,
        details: [
          ["Sams folder", row.SamsID],
          ["Brand / model", `${row.Brand || "—"} / ${row.Model || "—"}`],
          ["Comment", row.Comment],
          ["Price", moneyFromAccess(row.Price)],
          ["Price 1", moneyFromAccess(row.Price1)],
          ["Flags", `PhotoFact ${row.PhotoFactFlag || "—"} · EFact ${row.EFactFlag || "—"} · CopyService ${row.CopyServiceFlag || "—"} · Book ${row.BookFlag || "—"}`],
        ],
        copyText: `${title}\nSams folder: ${row.SamsID || "—"}\nComment: ${row.Comment || "—"}\nPrice: ${moneyFromAccess(row.Price)}`,
      }));
    }
  }

  function renderSimto(rows) {
    for (const row of rows) {
      els.results.append(makeArticle({
        title: `${row.grpMANU || "Unknown brand"}${row.grpMOD ? ` ${row.grpMOD}` : ""}`,
        badges: [
          { text: row.grpTYPE || "UNKNOWN", className: "type" },
          { text: `group ${row.grpRoot || "—"}`, className: "id" },
        ],
        problem: `Sibling model in power group ${row.grpRoot || "—"} (${row.grpTYPE || "unknown type"}).`,
        details: [
          ["Manufacturer", row.grpMANU],
          ["Model", row.grpMOD],
          ["Type", row.grpTYPE],
          ["Power group root", row.grpRoot],
        ],
        copyText: `${row.grpMANU || "Unknown brand"} ${row.grpMOD || ""}\nType: ${row.grpTYPE || "—"}\nPower group: ${row.grpRoot || "—"}`,
      }));
    }
  }

  function renderResults(tab, rows) {
    els.results.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No entries matched those words.";
      els.results.append(empty);
      return;
    }
    if (tab === "tips") renderTips(rows);
    else if (tab === "ecg") renderEcg(rows);
    else if (tab === "sams") renderSams(rows);
    else renderSimto(rows);
  }

  function renderPager() {
    const show = state.total > PAGE_SIZE;
    els.pager.hidden = !show;
    els.prev.disabled = state.busy || state.page <= 1;
    els.next.disabled = state.busy || state.page >= state.pages;
    els.pageLabel.textContent = `Page ${state.page.toLocaleString()} of ${state.pages.toLocaleString()}`;
  }

  async function runSearch({ updateHistory = true } = {}) {
    if (!state.kdtv) return;
    const request = ++requestSeq;
    const tab = state.tab;
    const cfg = TABS[tab];
    const filters = currentFilters();
    state.q = filters.q;
    state.brand = filters.brand;
    state.type = filters.type;

    if (!filters.q) {
      setBusy(false);
      renderEmptyPrompt(tab);
      if (updateHistory) writeUrl();
      return;
    }

    setBusy(true);
    setStatus(`Searching for “${filters.q}”…`);
    try {
      if (cfg.source === "ref" && !state.ref) {
        setStatus("Loading reference data…");
        await ensureRef();
      }
      if (request !== requestSeq || state.tab !== tab) return;

      let result;
      if (tab === "tips") result = await queryTips(filters.q, filters.brand, filters.type);
      else if (tab === "ecg") result = await queryEcg(filters.q);
      else if (tab === "sams") result = await querySams(filters.q);
      else result = await querySimto(filters.q);

      if (request !== requestSeq || state.tab !== tab) return;

      state.page = result.page;
      state.pages = result.pages;
      state.total = result.total;
      renderResults(tab, result.rows);
      renderPager();
      els.summary.textContent = `${displayCount(state.total)} ${cfg.unit}`;
      setStatus(state.total ? "" : "No matches. Try fewer words or clear the filters.");
      document.body.dataset.total = String(state.total);
      document.body.dataset.page = String(state.page);
      window.__WINSTIPS__ = { ready: true, tab, total: state.total, page: state.page, q: filters.q };
      if (updateHistory) writeUrl();
    } catch (error) {
      if (request !== requestSeq || state.tab !== tab) return;
      console.error(error);
      setStatus(`Search failed: ${error?.message || error}`, true);
      els.summary.textContent = "";
      els.results.replaceChildren();
    } finally {
      if (request === requestSeq && state.tab === tab) {
        setBusy(false);
        renderPager();
      }
    }
  }

  async function switchTab(tab) {
    if (!TABS[tab] || state.tab === tab) return;
    state.tab = tab;
    state.page = 1;
    requestSeq += 1;
    applyTabUi();
    if (!els.q.value.trim()) {
      setBusy(false);
      renderEmptyPrompt(tab);
      writeUrl();
      return;
    }
    await runSearch();
  }

  function bindTabs() {
    for (const button of els.tabs) {
      button.addEventListener("click", () => switchTab(button.dataset.tab));
    }
  }

  function bindSearch() {
    els.form.addEventListener("submit", (event) => {
      event.preventDefault();
      state.page = 1;
      runSearch();
    });
    els.q.addEventListener("input", () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        state.page = 1;
        runSearch();
      }, 300);
    });
    els.brand.addEventListener("change", () => { if (state.tab === "tips") { state.page = 1; runSearch(); } });
    els.type.addEventListener("change", () => { if (state.tab === "tips") { state.page = 1; runSearch(); } });
    els.clear.addEventListener("click", () => {
      els.q.value = "";
      els.brand.value = "";
      els.type.value = "";
      state.page = 1;
      runSearch();
      els.q.focus();
    });
    els.prev.addEventListener("click", () => {
      if (state.page > 1) { state.page -= 1; runSearch(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });
    els.next.addEventListener("click", () => {
      if (state.page < state.pages) { state.page += 1; runSearch(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });
    window.addEventListener("popstate", () => {
      readUrl();
      runSearch({ updateHistory: false });
    });
  }

  async function init() {
    try {
      const kd = await createDb("db/config.json");
      state.kdtv = kd.db;
      state.kdtvWorker = kd.worker;
      await populateFilters();
      readUrl();
      bindTabs();
      bindSearch();
      setStatus("Search index ready.");
      await runSearch({ updateHistory: false });
    } catch (error) {
      console.error(error);
      setStatus(`Could not load the search index: ${error?.message || error}`, true);
      document.body.dataset.status = "error";
    }
  }

  init();
})();
