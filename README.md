# WinSTIPS Vintage Electronics Repair Archive

**Vintage Electronics Repair (TV, VCR, Audio, Monitor, Camcorder, etc.)**

**Original creator:** WinSTIPS was created and published by **Paul Gendreau** and
**Service Software** ([ServiceSoftware.com](https://www.servicesoftware.com)). This is
an independent, non-commercial preservation archive and is not affiliated with
Service Software. Thanks also to the thousands of bench technicians whose repair
knowledge built this resource.

## About This Web Archive

This repository is the static, client-side search front end for the WinSTIPS
community archive. It provides full-text search across **221,206 archived repair
tips** for TV, VCR, projection/LCD/plasma, monitor, audio, camcorder, and related
vintage electronics.

The search app has four tabs:

| Tab | Data |
|---|---|
| **Repair Tips** | 221,206 archived KDTV repair tips |
| **Part Cross-Ref (ECG)** | Philips ECG semiconductor cross-reference |
| **Sams Manuals** | Sams Photofact model/folder index |
| **Similar Models (SimTo)** | Power-group/model mapping |

Search runs entirely in the browser using SQLite FTS5 through `sql.js-httpvfs`.
The databases are served in chunks, so only the index pages needed for a query
are requested.

## Reference Data and Rights

The bundled reference tables include:

- the **Philips ECG** semiconductor cross-reference;
- **only the Howard W. Sams & Co. Sams Photofact model/folder index**;
- SimTo power-group/model mappings.

**No copyrighted Sams manuals or schematics are hosted in this archive.** The
Sams data is limited to the model/folder index.

These reference tables are included for historical preservation and research.
Rights remain with their respective owners.

## Repository Contents

| Path | Purpose |
|---|---|
| `index.html` | Search interface and attribution |
| `app.js` | Search, tab, pagination, and worker logic |
| `styles.css` | Responsive desktop/mobile styling |
| `db/` | Chunked SQLite databases and `sql.js-httpvfs` configs |
| `vendor/` | Vendored browser SQLite/search runtime |
| `.nojekyll` | GitHub Pages Jekyll bypass |

## Full Archive and Downloads

The complete CSV/SQLite archive, bonus reference files, and preservation
documentation are available at:

https://archive.org/download/winstips-electronics-repair-archive

The static app is designed for GitHub Pages and needs a host that supports HTTP
Range requests. GitHub Pages provides that support.

## Rights-Holder Contact

If Paul Gendreau or any rights holder has questions, requests updates to
attribution, or wishes to request removal, please open an issue at
https://github.com/PythonTrousers/winstips-repair-archive/issues or email
[ryanbrowndesign@gmail.com](mailto:ryanbrowndesign@gmail.com). A GitHub account is
not required to use email.

## Preservation Notice

This is an independent, non-commercial, ad-free historical preservation project.
It is not affiliated with, endorsed by, or sponsored by Service Software or any
rights holder.
