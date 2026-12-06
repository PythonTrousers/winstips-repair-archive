(() => {
  "use strict";

  const PAGE_SIZE = 20;
  const ASSET_VERSION = "20261205c";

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
    model: document.getElementById("model"),
    filterRow: document.getElementById("filter-row"),
    clear: document.getElementById("clear"),
    powerToggle: document.getElementById("power-toggle"),
    powerPanel: document.getElementById("power-panel"),
    powerClear: document.getElementById("power-clear"),
    problem: document.getElementById("problem"),
    info: document.getElementById("info"),
    solution: document.getElementById("solution"),
    viewToggle: document.getElementById("view-toggle"),
    viewButtons: [...document.querySelectorAll("[data-view]")],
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

  const comboInstances = [];
  const combos = {
    brand: createCombo("brand", "All brands"),
    type: createCombo("type", "All types"),
    model: createCombo("model", "All models", "Select a manufacturer to browse models..."),
  };

  const state = {
    tab: "tips",
    q: "",
    brand: "",
    type: "",
    model: "",
    problem: "",
    info: "",
    solution: "",
    view: "cards",
    page: 1,
    total: 0,
    pages: 1,
    busy: false,
    rows: [],
    resultTab: "tips",
    kdtv: null,
    kdtvWorker: null,
    ref: null,
    refWorker: null,
    refPromise: null,
    modelCache: new Map(),
  };

  let debounceTimer = 0;
  let requestSeq = 0;
  let modelSeq = 0;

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
      model: els.model.value || state.model,
      problem: els.problem.value.trim(),
      info: els.info.value.trim(),
      solution: els.solution.value.trim(),
    };
  }

  function hasTipFilters(filters = currentFilters()) {
    return Boolean(
      filters.brand || filters.type || filters.model ||
      filters.problem || filters.info || filters.solution
    );
  }

  function buildTipsFts(q, problem, info, solution, brand, type, model) {
    const parts = [];
    const main = buildFtsQuery(q);
    if (main) parts.push(main);
    const problemQuery = buildFtsQuery(problem);
    if (problemQuery) parts.push(`PROBLEM : (${problemQuery})`);
    const infoQuery = buildFtsQuery(info);
    if (infoQuery) parts.push(`INFO : (${infoQuery})`);
    // The database column is FixALL; the UI labels it Solution.
    const solutionQuery = buildFtsQuery(solution);
    if (solutionQuery) parts.push(`FixALL : (${solutionQuery})`);

    if (!parts.length) return "";
    const textQuery = `(${parts.join(" AND ")})`;

    // When a text query exists, pre-filter the FTS candidate set with the
    // selected browse columns too. The exact SQL filters below remain the
    // authority; these only avoid scanning the whole FTS index for a narrow
    // model query. An exact row always contains all of its own tokens.
    const filterParts = [];
    const brandQuery = buildFtsQuery(brand);
    if (brandQuery) filterParts.push(`MANU : (${brandQuery})`);
    const typeQuery = buildFtsQuery(type);
    if (typeQuery) filterParts.push(`TYPE : (${typeQuery})`);
    const modelQuery = buildFtsQuery(model);
    if (modelQuery) filterParts.push(`MODEL : (${modelQuery})`);
    return [textQuery, ...filterParts].join(" AND ");
  }

  function setPowerOpen(open) {
    els.powerPanel.hidden = !open;
    els.powerToggle.setAttribute("aria-expanded", String(open));
    els.powerToggle.textContent = open ? "Power Search ▴" : "Power Search ▾";
  }

  function setView(view) {
    state.view = view === "list" ? "list" : "cards";
    for (const button of els.viewButtons) {
      const active = button.dataset.view === state.view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    if (state.resultTab === "tips" && state.rows.length) {
      renderResults("tips", state.rows);
    }
    if (window.__WINSTIPS__) window.__WINSTIPS__.view = state.view;
  }

  function activeConfig() {
    return TABS[state.tab] || TABS.tips;
  }

  function readUrl() {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get("tab") || "tips";
    state.tab = TABS[requestedTab] ? requestedTab : "tips";
    const tips = state.tab === "tips";
    els.q.value = params.get("q") || "";
    const brandValue = tips ? (params.get("brand") || "") : "";
    const typeValue = tips ? (params.get("type") || "") : "";
    combos.brand.setValue(brandValue);
    combos.type.setValue(typeValue);
    state.model = tips && brandValue ? (params.get("model") || "") : "";
    if (!tips || !brandValue) {
      resetModelSelect("Select a manufacturer to browse models...");
    } else {
      combos.model.setValue(state.model);
    }
    state.problem = tips ? (params.get("problem") || "") : "";
    state.info = tips ? (params.get("info") || "") : "";
    state.solution = tips ? (params.get("solution") || "") : "";
    els.problem.value = state.problem;
    els.info.value = state.info;
    els.solution.value = state.solution;
    state.view = params.get("view") === "list" ? "list" : "cards";
    setView(state.view);
    setPowerOpen(tips && Boolean(state.problem || state.info || state.solution));
    const page = Number.parseInt(params.get("page") || "1", 10);
    state.page = Number.isFinite(page) && page > 0 ? page : 1;
    applyTabUi();
  }

  function writeUrl() {
    const params = new URLSearchParams();
    if (state.tab !== "tips") params.set("tab", state.tab);
    const f = currentFilters();
    if (f.q) params.set("q", f.q);
    if (state.tab === "tips") {
      if (f.brand) params.set("brand", f.brand);
      if (f.type) params.set("type", f.type);
      if (f.model) params.set("model", f.model);
      if (f.problem) params.set("problem", f.problem);
      if (f.info) params.set("info", f.info);
      if (f.solution) params.set("solution", f.solution);
      if (state.view === "list") params.set("view", "list");
    }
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
    els.powerToggle.hidden = !cfg.filters;
    els.viewToggle.hidden = !cfg.filters;
    if (!cfg.filters) {
      setPowerOpen(false);
    }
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
      state.refPromise = createDb(`db/ref_config.json?v=${ASSET_VERSION}`)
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
    combos.brand.setOptions([
      { value: "", label: "All brands" },
      ...brands.map((row) => ({ value: row.MANU, label: row.MANU })),
    ]);
    const types = await state.kdtv.query(
      "SELECT DISTINCT TYPE FROM kdtv WHERE TYPE <> '' ORDER BY TYPE COLLATE NOCASE"
    );
    combos.type.setOptions([
      { value: "", label: "All types" },
      ...types.map((row) => ({ value: row.TYPE, label: row.TYPE })),
    ]);
  }

  function createCombo(id, allLabel, placeholder = allLabel) {
    const root = document.getElementById(`${id}-combo`);
    const button = document.getElementById(`${id}-button`);
    const valueEl = document.getElementById(`${id}-value`);
    const popover = document.getElementById(`${id}-popover`);
    const search = document.getElementById(`${id}-search`);
    const optionsEl = document.getElementById(`${id}-options`);
    const hint = document.getElementById(`${id}-hint`);
    const hidden = document.getElementById(id);
    let items = [{ value: "", label: allLabel }];
    let disabled = button.disabled;
    let isOpen = false;
    let active = -1;
    let rendered = [];
    let placeholderText = placeholder;

    const combo = {
      get value() { return hidden.value; },
      set value(value) { setValue(value); },
      get disabled() { return disabled; },
      set disabled(value) { setDisabled(value); },
      setOptions,
      setValue,
      setDisabled,
      setPlaceholder(text) {
        placeholderText = text;
        updateButton();
      },
      focus() { button.focus(); },
      close,
    };
    comboInstances.push(combo);

    function currentItem() {
      return items.find((item) => item.value === hidden.value);
    }

    function updateButton() {
      if (disabled) {
        valueEl.textContent = placeholderText;
        return;
      }
      const item = currentItem();
      valueEl.textContent = item ? item.label : (hidden.value || allLabel);
    }

    function setValue(value) {
      hidden.value = value == null ? "" : String(value);
      updateButton();
    }

    function setDisabled(value) {
      disabled = Boolean(value);
      button.disabled = disabled;
      if (disabled) close();
      updateButton();
    }

    function setOptions(nextItems, { selected = hidden.value } = {}) {
      const source = Array.isArray(nextItems) ? nextItems.slice() : [];
      if (!source.some((item) => item.value === "")) {
        source.unshift({ value: "", label: allLabel });
      }
      items = source;
      const allowed = items.some((item) => item.value === selected);
      hidden.value = allowed ? selected : "";
      updateButton();
      if (isOpen) render();
    }

    function close() {
      if (!isOpen) return;
      isOpen = false;
      popover.hidden = true;
      button.setAttribute("aria-expanded", "false");
      search.value = "";
      active = -1;
      rendered = [];
      optionsEl.replaceChildren();
      hint.hidden = true;
    }

    function open() {
      if (disabled || isOpen) return;
      for (const other of comboInstances) {
        if (other !== combo) other.close();
      }
      isOpen = true;
      popover.hidden = false;
      button.setAttribute("aria-expanded", "true");
      search.value = "";
      active = -1;
      render();
      window.requestAnimationFrame(() => search.focus());
    }

    function setActive(index) {
      if (!rendered.length) {
        active = -1;
        return;
      }
      active = Math.max(0, Math.min(index, rendered.length - 1));
      for (let i = 0; i < rendered.length; i += 1) {
        const item = rendered[i];
        item.el.classList.toggle("active", i === active);
        item.el.setAttribute("aria-selected", String(i === active));
      }
      search.setAttribute("aria-activedescendant", rendered[active].el.id);
      rendered[active].el.scrollIntoView({ block: "nearest" });
    }

    function select(value) {
      setValue(value);
      close();
      button.focus();
      hidden.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function makeOption(item, extraClass = "") {
      const el = document.createElement("button");
      el.type = "button";
      el.className = `combo-option ${extraClass}`.trim();
      el.textContent = item.label;
      el.dataset.value = item.value;
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", String(item.value === hidden.value));
      el.addEventListener("click", () => select(item.value));
      return el;
    }

    function render() {
      const query = search.value.trim().toLocaleLowerCase();
      const allItem = items.find((item) => item.value === "") || { value: "", label: allLabel };
      let matches = items.filter((item) => item.value !== "");
      if (query) {
        matches = matches.filter((item) => {
          const label = item.label.toLocaleLowerCase();
          return label.includes(query) || item.value.toLocaleLowerCase().includes(query);
        });
        matches.sort((a, b) => {
          const aStart = a.label.toLocaleLowerCase().startsWith(query) ? 0 : 1;
          const bStart = b.label.toLocaleLowerCase().startsWith(query) ? 0 : 1;
          return aStart - bStart;
        });
      }

      const total = matches.length;
      const visible = matches.slice(0, 200);
      optionsEl.replaceChildren();
      const allEl = makeOption(allItem, "all");
      optionsEl.append(allEl);
      rendered = [{ value: allItem.value, label: allItem.label, el: allEl }];
      for (const item of visible) {
        const el = makeOption(item);
        optionsEl.append(el);
        rendered.push({ value: item.value, label: item.label, el });
      }
      rendered.forEach((item, index) => { item.el.id = `${id}-option-${index}`; });
      hint.hidden = total <= 200;
      hint.textContent = total > 200
        ? `Showing 200 of ${total.toLocaleString()} — type to narrow`
        : "";
      search.removeAttribute("aria-activedescendant");
      active = -1;
    }

    function moveActive(delta) {
      if (!isOpen) return;
      if (!rendered.length) return;
      if (active < 0) {
        setActive(delta > 0 ? 0 : rendered.length - 1);
      } else {
        setActive(active + delta);
      }
    }

    button.addEventListener("click", () => {
      if (isOpen) close();
      else open();
    });
    button.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      } else if (event.key === "Escape") {
        close();
      }
    });
    search.addEventListener("input", render);
    search.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveActive(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveActive(-1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (active >= 0) {
          select(rendered[active].value);
        } else if (rendered.length > 1 && search.value.trim()) {
          select(rendered[1].value);
        } else if (rendered.length) {
          select(rendered[0].value);
        }
      } else if (event.key === "Escape") {
        event.preventDefault();
        close();
        button.focus();
      }
    });
    document.addEventListener("pointerdown", (event) => {
      if (isOpen && !root.contains(event.target)) close();
    });
    return combo;
  }

  function resetModelSelect(message) {
    state.model = "";
    combos.model.setPlaceholder(message);
    combos.model.setOptions([{ value: "", label: message }], { selected: "" });
    combos.model.setDisabled(true);
  }

  async function loadModels({ selected = state.model || els.model.value || "" } = {}) {
    const brand = els.brand.value;
    const type = els.type.value;
    const request = ++modelSeq;

    if (!brand) {
      resetModelSelect("Select a manufacturer to browse models...");
      return;
    }

    const cacheKey = `${brand}\u0000${type}`;
    let rows = state.modelCache.get(cacheKey);
    try {
      if (!rows) {
        combos.model.setPlaceholder("Loading models...");
        combos.model.setOptions([{ value: "", label: "Loading models..." }], { selected: "" });
        combos.model.setDisabled(true);
        rows = type
          ? await state.kdtv.query(
              `SELECT MODEL, COUNT(*) AS cnt
               FROM kdtv
               WHERE MANU = ? AND TYPE = ?
               GROUP BY MODEL
               ORDER BY MODEL`,
              [brand, type]
            )
          : await state.kdtv.query(
              `SELECT MODEL, COUNT(*) AS cnt
               FROM kdtv
               WHERE MANU = ?
               GROUP BY MODEL
               ORDER BY MODEL`,
              [brand]
            );
        if (request !== modelSeq || state.tab !== "tips") return;
        state.modelCache.set(cacheKey, rows);
      }
      if (request !== modelSeq || state.tab !== "tips") return;

      const options = [{ value: "", label: "All models" }];
      for (const row of rows) {
        const value = String(row.MODEL ?? "");
        const label = value.trim();
        if (!label) continue;
        options.push({ value, label: `${label} (${Number(row.cnt || 0).toLocaleString()})` });
      }
      combos.model.setPlaceholder("Select a manufacturer to browse models...");
      combos.model.setOptions(options, { selected });
      combos.model.setDisabled(false);
      state.model = combos.model.value;
    } catch (error) {
      if (request !== modelSeq) return;
      console.error(error);
      resetModelSelect("Models could not be loaded");
      setStatus(`Could not load models: ${error?.message || error}`, true);
    }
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

  function makeArticle({ title, badges = [], problem, details = [], copyValue, simtoModel }) {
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
    copy.addEventListener("click", () => copyText(copyValue, copy));
    actions.append(copy);
    if (simtoModel) {
      const simto = document.createElement("button");
      simto.type = "button";
      simto.className = "check-simto";
      simto.textContent = "Check SimTo";
      simto.addEventListener("click", () => {
        els.q.value = simtoModel;
        state.page = 1;
        switchTab("simto");
      });
      actions.append(simto);
    }

    article.append(top, problemText, detailsEl, actions);
    return article;
  }

  function renderEmptyPrompt(tab) {
    const cfg = TABS[tab];
    state.page = 1;
    state.total = cfg.total;
    state.pages = 1;
    state.rows = [];
    state.resultTab = tab;
    els.results.replaceChildren();
    els.results.classList.remove("list-view");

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
    window.__WINSTIPS__ = { ready: true, tab, total: cfg.total, page: 1, q: "", view: state.view };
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

  async function queryTips(q, brand, type, model, problem, info, solution) {
    const fts = buildTipsFts(q, problem, info, solution, brand, type, model);
    if ((q.trim() || problem.trim() || info.trim() || solution.trim()) && !fts) {
      return { total: 0, pages: 1, page: 1, rows: [] };
    }
    // Keep the FTS5 MATCH on the outer side of the join. The previous
    // `JOIN` allowed SQLite to probe kdtv_fts with `rowid = ?` + MATCH,
    // which triggers the sql-wasm FTS5 inner-loop failure.
    const from = fts ? "kdtv_fts CROSS JOIN kdtv k ON k.RecordID = kdtv_fts.rowid" : "kdtv k";
    const where = [];
    const params = [];
    if (fts) { where.push("kdtv_fts MATCH ?"); params.push(fts); }
    if (brand) { where.push("k.MANU = ?"); params.push(brand); }
    if (type) { where.push("k.TYPE = ?"); params.push(type); }
    if (model) { where.push("k.MODEL = ?"); params.push(model); }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = fts && !brand && !type && !model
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
       ${fts ? "ORDER BY kdtv_fts.rank" : "ORDER BY k.MODEL, k.rowid"}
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
        copyValue: formatTip(row),
        simtoModel: row.MODEL || "",
      }));
    }
  }

  function renderTipsList(rows) {
    for (const row of rows) {
      const details = document.createElement("details");
      details.className = "result list-result";

      const summary = document.createElement("summary");
      summary.className = "list-summary";
      const brand = document.createElement("span");
      brand.className = "list-brand";
      brand.textContent = row.MANU || "Unknown brand";
      const model = document.createElement("span");
      model.className = "list-model";
      model.textContent = row.MODEL || "—";
      const type = document.createElement("span");
      type.className = "list-type";
      type.textContent = row.TYPE || "UNKNOWN";
      const problem = document.createElement("span");
      problem.className = "list-problem";
      problem.textContent = row.PROBLEM || "No summary text.";
      summary.append(brand, model, type, problem);

      const body = document.createElement("div");
      body.className = "list-details";
      body.append(
        detailSection("Problem", row.PROBLEM),
        detailSection("Info", row.INFO),
        detailSection("Fix / Solution", row.FixALL),
        detailSection("Tip metadata", `RecordID ${row.RecordID}${row.TipSer ? ` · TipSer ${row.TipSer}` : ""}`)
      );

      const actions = document.createElement("div");
      actions.className = "list-actions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "copy";
      copy.textContent = "Copy";
      copy.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        copyText(formatTip(row), copy);
      });
      actions.append(copy);
      if (row.MODEL) {
        const simto = document.createElement("button");
        simto.type = "button";
        simto.className = "check-simto";
        simto.textContent = "Check SimTo";
        simto.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          els.q.value = row.MODEL;
          state.page = 1;
          switchTab("simto");
        });
        actions.append(simto);
      }
      body.append(actions);

      details.append(summary, body);
      els.results.append(details);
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
        copyValue: `ECG ${row.ECG || "—"}\nCross-ref: ${row.sub || "—"}\nECGName ID: ${row.ECGNameID}\nECGMain ID: ${row.ECGMainID}`,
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
        copyValue: `${title}\nSams folder: ${row.SamsID || "—"}\nComment: ${row.Comment || "—"}\nPrice: ${moneyFromAccess(row.Price)}`,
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
        copyValue: `${row.grpMANU || "Unknown brand"} ${row.grpMOD || ""}\nType: ${row.grpTYPE || "—"}\nPower group: ${row.grpRoot || "—"}`,
      }));
    }
  }

  function renderResults(tab, rows) {
    els.results.replaceChildren();
    els.results.classList.toggle("list-view", tab === "tips" && state.view === "list");
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No entries matched those words.";
      els.results.append(empty);
      return;
    }
    if (tab === "tips") {
      if (state.view === "list") renderTipsList(rows);
      else renderTips(rows);
    } else if (tab === "ecg") renderEcg(rows);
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
    state.model = filters.model;
    state.problem = filters.problem;
    state.info = filters.info;
    state.solution = filters.solution;

    if (!filters.q && (tab !== "tips" || !hasTipFilters(filters))) {
      setBusy(false);
      state.rows = [];
      state.resultTab = tab;
      renderEmptyPrompt(tab);
      if (updateHistory) writeUrl();
      return;
    }

    setBusy(true);
    setStatus(filters.q ? `Searching for “${filters.q}”…` : "Loading matching tips…");
    try {
      if (cfg.source === "ref" && !state.ref) {
        setStatus("Loading reference data…");
        await ensureRef();
      }
      if (request !== requestSeq || state.tab !== tab) return;

      let result;
      if (tab === "tips") result = await queryTips(
        filters.q, filters.brand, filters.type, filters.model,
        filters.problem, filters.info, filters.solution
      );
      else if (tab === "ecg") result = await queryEcg(filters.q);
      else if (tab === "sams") result = await querySams(filters.q);
      else result = await querySimto(filters.q);

      if (request !== requestSeq || state.tab !== tab) return;

      state.page = result.page;
      state.pages = result.pages;
      state.total = result.total;
      state.rows = result.rows;
      state.resultTab = tab;
      renderResults(tab, result.rows);
      renderPager();
      els.summary.textContent = `${displayCount(state.total)} ${cfg.unit}`;
      setStatus(state.total ? "" : "No matches. Try fewer words or clear the filters.");
      document.body.dataset.total = String(state.total);
      document.body.dataset.page = String(state.page);
      window.__WINSTIPS__ = {
        ready: true, tab, total: state.total, page: state.page, q: filters.q,
        brand: filters.brand, type: filters.type, model: filters.model,
        problem: filters.problem, info: filters.info, solution: filters.solution,
        view: state.view,
      };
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
    if (!els.q.value.trim() && (tab !== "tips" || !hasTipFilters())) {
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

  function scheduleSearch() {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      state.page = 1;
      runSearch();
    }, 300);
  }

  function clearDropdownFilters() {
    combos.brand.setValue("");
    combos.type.setValue("");
    resetModelSelect("Select a manufacturer to browse models...");
    state.page = 1;
    runSearch();
  }

  function clearPowerSearch() {
    els.problem.value = "";
    els.info.value = "";
    els.solution.value = "";
    state.page = 1;
    runSearch();
  }

  function bindSearch() {
    els.form.addEventListener("submit", (event) => {
      event.preventDefault();
      window.clearTimeout(debounceTimer);
      state.page = 1;
      runSearch();
    });
    els.q.addEventListener("input", scheduleSearch);
    els.q.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      window.clearTimeout(debounceTimer);
      state.page = 1;
      runSearch();
    });
    els.brand.addEventListener("change", async () => {
      if (state.tab !== "tips") return;
      state.page = 1;
      state.model = "";
      els.model.value = "";
      await loadModels({ selected: "" });
      runSearch();
    });
    els.type.addEventListener("change", async () => {
      if (state.tab !== "tips") return;
      state.page = 1;
      if (els.brand.value) await loadModels({ selected: els.model.value || state.model });
      else resetModelSelect("Select a manufacturer to browse models...");
      runSearch();
    });
    els.model.addEventListener("change", () => {
      if (state.tab !== "tips") return;
      state.model = els.model.value;
      state.page = 1;
      runSearch();
    });
    for (const input of [els.problem, els.info, els.solution]) {
      input.addEventListener("input", scheduleSearch);
    }
    els.powerToggle.addEventListener("click", () => {
      setPowerOpen(els.powerPanel.hidden);
    });
    els.powerClear.addEventListener("click", () => {
      clearPowerSearch();
      els.problem.focus();
    });
    for (const button of els.viewButtons) {
      button.addEventListener("click", () => {
        setView(button.dataset.view);
        writeUrl();
      });
    }
    els.clear.addEventListener("click", () => {
      clearDropdownFilters();
      combos.brand.focus();
    });
    els.prev.addEventListener("click", () => {
      if (state.page > 1) { state.page -= 1; runSearch(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });
    els.next.addEventListener("click", () => {
      if (state.page < state.pages) { state.page += 1; runSearch(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });
    window.addEventListener("popstate", async () => {
      readUrl();
      if (state.tab === "tips" && els.brand.value) await loadModels({ selected: state.model });
      runSearch({ updateHistory: false });
    });
  }

  async function init() {
    try {
      const kd = await createDb(`db/config.json?v=${ASSET_VERSION}`);
      state.kdtv = kd.db;
      state.kdtvWorker = kd.worker;
      await populateFilters();
      readUrl();
      if (state.tab === "tips" && els.brand.value) {
        await loadModels({ selected: state.model });
      }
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

