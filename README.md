# WinSTIPS Vintage Electronics Repair Archive

**[Launch the Live Search App](https://pythontrousers.github.io/winstips-repair-archive/)** | **[Download Raw CSV & SQLite Files (Internet Archive)](https://archive.org/details/winstips-electronics-repair-archive)**

A free, ad-free, zero-install web archive preserving the repair databases from the defunct **WinSTIPS** software (*Service Software*). Everything runs client-side in your browser using SQLite FTS5 over HTTP Range requests (`sql.js-httpvfs`)—no logins, no paywalls, and no software installation required.

---

## What's Inside (4 Searchable Tabs)

* **Repair Tips (KDTV) — 221,206 tips** across 998 brands and 124 equipment types:
  * TV (105,673) | VCR (34,098) | Projection TV (26,100) | Monitor (12,955)
  * LCD (9,454) | TV/VCR Combos (6,244) | Audio (5,811) | Plasma (4,247)
  * Camcorder/Camera (3,190) | DLP (2,015) | LED (1,688) | Microwave (675) + more
* **Part Cross-Ref (ECG) — 305,760 rows:** Philips ECG semiconductor replacement lookup for obsolete transistors, diodes, and ICs.
* **Sams Manuals — 213,257 rows:** Sams Photofact folder index across 1,063 brands *(model/chassis folder number index only—full schematics are not hosted here)*.
* **Similar Models (SimTo) — 25,223 rows:** "Similar To" chassis and power-supply cross-reference for finding sibling or rebadged models.

### Search Features
* **Automatic prefix matching:** Partial model and part numbers match automatically (e.g., `KV-27`, `2SC`, `27F53`).
* **Exact phrases:** Wrap multi-word symptoms in quotes (e.g., `"no power"`, `"vertical collapse"`).
* **Browse & Power Search:** Filter by Manufacturer, Equipment Type, and Model, or search specific fields (`Problem`, `Info`, `Solution`).
* **Shareable links:** Search URLs update with query parameters so you can link directly to results on forums.

---

## What's in This Repository

This repository holds the static web frontend deployed to GitHub Pages:

* `index.html` & `app.js` — Single-page search interface and client-side SQLite query engine.
* `db/` — Pre-indexed, 10 MiB-chunked SQLite databases (`kdtv_v2.sqlite3.*` and lazy-loaded `ref_v2.sqlite3.*`) plus `sql.js-httpvfs` configuration files.
* `.nojekyll` — Tells GitHub Pages to serve all static assets directly without Jekyll processing.

`styles.css` and `app.js` use `?v=20261205c`; database configs use
`?v=20261205c`. Database chunks use the `_v2` filename prefix so browsers and
the GitHub Pages CDN cannot combine stale cached range responses with a newer
database.

If you want the full, unchunked **UTF-8 CSV** and **SQLite** databases (with verified `SHA256SUMS`) for offline use, grab them from the **[Internet Archive mirror](https://archive.org/details/winstips-electronics-repair-archive)**.

---

## Attribution & Preservation Notice

* **Original Creator:** WinSTIPS was originally created and published by **Paul Gendreau** and **Service Software** (`ServiceSoftware.com`), built on decades of repair tips contributed by bench technicians.
* **Bundled Reference Data:** Includes archived reference tables from **Philips ECG** and **Howard W. Sams & Co.** (Sams Photofact index).
* **Non-Commercial Archive:** This is an independent, non-commercial, ad-free historical preservation project with no affiliation with Service Software.
* **Rights-Holder Contact:** If Paul Gendreau or any rights holder has questions, attribution updates, or a removal request, please open an issue on this repository or email `ryanbrowndesign@gmail.com`.
