# Feature parity with Data Kitchen

Status: `have` (built, not necessarily verified), `partial`, `todo`, `differs` (done another way on purpose). Only mark an item
`verified` after a test or a check in the running app, and name it.

Sources: **A** = jeff-zucker/data-kitchen 1.0.1 (archived),
**B** = solid/data-kitchen 2.4.3 (maintained; read from a clone, 2026-11-25).

## A. Archived app (complete this first)
| Feature | Status |
|---|---|
| SolidOS databrowser, address field | verified (e2e 22-basics, 01) |
| URI shortcuts `./`, `/`, `@prefix:term` | verified (e2e 22-basics) |
| Move up a level | verified (e2e 22-basics, up to the server root) |
| Bookmarks menu, editable | verified (e2e 22-basics, 23-basics-restart; tests/fields-plain, fields-compat, config): add, rename, change the address, reorder, remove, restart, in the Bookmarks page and bar; the star knows shortcuts; the native menu gets the same list, its contents are not read in a test |
| Start page, last visited page | verified (e2e 34-appearance-restart); choose tabs, last page or home in Settings; recheck: 33/34 failed at 00:22 with the display off |
| Window size and position from settings | verified (e2e 33/34 across a restart, 37 from an imported settings file); recheck: 33/34 failed at 00:22 with the display off |
| Login, change identity, logout | verified (e2e 01-browse-login-write: redirect login at the test IdP, owner writes; 02-restart-persistence: session restored after restart and after a reload during the restore, logout). Untested: the keychain prompt after an update. It was not reproduced (a re-signed run at 07:58 restored without a prompt); only a simulated frozen page was tested (e2e/manual/frozen-start.json: no reload; the native notice was not yet seen because the window reported itself not visible) |
| Several stored identities (A kept passwords in config) | verified (e2e 41-accounts-restart); differs: no passwords stored, revocable app logins in the Keychain instead |
| Open an ordinary web page in a tab | verified (e2e 32-web-page, 38-web-isolation) / differs: pages cannot reach this computer or the local network |
| File manager: copy, move, delete; with/without ACL; merge keep source/target | verified: tests/files-engine, files-acl, files-real-pod; e2e 20-files, 25-group-moves (group permissions, checked with a second account) (the macOS file dialog itself is not covered) |
| SPARQL query form: endpoint, query, "all triples", linked result table | verified (e2e 31-query, with Wikidata; tests/query.test.ts); adds paging, CSV, whole folders |
| Context menu on links: save to pod or file, query as endpoint, rebase browser, move up, dev tools | verified (e2e 30-context-menu; tests/context-menu.test.ts); saving opens the filled-in file manager |
| "Edit with" external editors from settings | verified (e2e 35-editors; tests/editors.test.ts); differs: only Mac apps, uploads on save with a conflict check |
| Settings form, stored as RDF (`config.ttl`) | verified (e2e 37-settings-rdf; tests/settings-rdf.test.ts); differs: `config.json` leads, `config.ttl` is a copy; export and import, never passwords |
| Local files as a pod (`file://`), app storage (`app://bfs/IndexedDB`) | differs: embedded sparq pod instead. Importing a local folder verified (file manager, This Mac → pod; e2e 20-files): nested folders, umlauts, spaces, URL characters, content types, empty folders |
| Help, About | verified (e2e 22-basics) |

## B. Maintained app
| Feature | Status |
|---|---|
| Embedded pod, private to the app; CORS proxy | verified (`cargo test --test pod_private`, `--test pod_lifecycle`; tests/fetchRouter.test.ts, `cargo test proxy`) / differs: sparq + Rust proxy; no gate token as in the original, private files and all changes need a login instead, public files are readable by any program on this Mac (see README) |
| UI from RDF: tabs, top-row buttons, menus, commands (`ui:Menu`, `ui:Component`, `ui:Link`, `ui:Command`) | verified (tests/plugins.test.ts, tests/plugins-app.test.ts, e2e 50-plugins, 51-plugins-restart): the original files load unchanged; stored on this Mac or in a pod folder. differs: `ui:region` only decides tab or browser, `if-logged-in` is ignored, components open this app's own pages. "Restart" is not tested |
| Plugin catalog (89 entries) and drag-and-drop Customize page | verified (tests/plugins.test.ts, e2e 50-plugins, 51-plugins-restart); addresses checked 2026-12-21 (`scripts/check-catalog.mjs`): 1 of 66 dead (Portable LibreChat, marked) |
| Dual-panel pod browser, drag and drop copy/move between pods | verified: tests/pods-model, e2e 21-pods; differs: own version instead of sol-pod, no undo |
| Different WebIDs logged in at the same time | verified (e2e 40-accounts, 42-accounts-session); differs: only one of them can be a normal page login, the others are remembered logins; a login is only sent to pods assigned to it |
| Remember login: revocable client credential in the OS keychain, silent login | verified (e2e 40-accounts, 41-accounts-restart; `cargo test accounts`); differs: the form is in the main window, forgetting asks for the account password |
| Forms generated from SHACL, saves validated against it | verified (tests/plugins.test.ts, tests/plugins-app.test.ts, e2e 50-plugins): plugin entries and the settings of weather, clock, calendar, search. differs: properties this app does not use are kept but not shown |
| Live graphs for RDF, Markdown, Mermaid | verified (e2e 36-graph; tests/graph.test.ts) |
| News (three-panel feeds, reader) | verified (tests/news.test.ts, e2e 71-dashboard): original feed list, editable; articles as cleaned text, original page in the browser |
| Music, movies, spoken word (Internet Archive), mini-player that keeps playing | verified (tests/media-library.test.ts, tests/media-queue.test.ts, e2e 70-media); media keys: Now Playing data is set, the keys themselves are not tested |
| Import local music, covers | verified (6 Rust tests in music.rs, e2e 72-local-music) / differs: files stay in place as in the original, but the album list is kept in a local file, not written as RDF into the pod's library |
| Images (Wikimedia) with viewer | verified (tests/media-library.test.ts, e2e 70-media) |
| Community Favorites | differs: favourites are saved on this Mac only (e2e 70-media). The shared list is not read (2.4.3 names no public address) and never written |
| Home dashboard: weather, clock, news; calendar; search | verified (tests/calendar.test.ts, tests/weather-clock.test.ts, e2e 71-dashboard) |
| SolidOS apps: address book, chat, meeting, notes, tasks | verified (e2e 50-plugins: all five created and opened on the embedded pod; adding entries is not tested). differs: created on request, not in advance; own template for tasks, the original's does not open as a tracker |
| Dev tools and Solid reference links | verified: menus and one link in the web page view (e2e 50-plugins), all addresses (`scripts/check-catalog.mjs`). dokieli: article created and opened (e2e 50-plugins); differs: it does not get the app's login |
| External sites in a native view with back, forward, reload, close | verified (e2e 32-web-page, including a hostile page) |
| Theme light/dark/system, text size | verified (e2e 33/34, across a restart); recheck: 33/34 failed at 00:22 with the display off |
| Provider list, pod locations in settings | done: add, remove, order, account per pod; routing verified (tests/accounts-routing), the settings buttons themselves only looked at |
| Context menu: open link in browser, copy link, open app in browser | verified: entries (e2e 30-context-menu). Opening the browser and the clipboard were not triggered in the test. differs: opens the current page, not the app, in the browser |
| Command line access to the pod (`dk-curl`) | differs: `bin/dk-curl` reads what anyone may read (scripts/e2e-tools.sh); no shared write token |
| Update check at start | todo; needs a release location first |
| Log file | verified (e2e 24-log, `cargo test applog`, tests/log.test.ts; every e2e run also searches the logs for test passwords and tokens): dk.log, 2 MB plus the previous one, without credentials; Log page, Show in Finder (button not triggered in the test) |
| Android, Windows, Linux, web and Netlify variants | not planned: this is the Mac app |

## Added here, not in Data Kitchen
Tabs with their own history, recent pages, native menus and shortcuts, runtime panes from your own pod, pod start/stop panel.

Copy and move to another pod, with links and access rules: verified (tests/transfer-copy, transfer-safety, transfer-login, transfer-ui; e2e 80-transfer, 82-transfer-interrupted, embedded pod to a Community Solid Server; also cancelled, logged out and with another account in the middle, and with 2,000 files).

Synced folders: verified (tests/transfer-sync, transfer-safety; e2e 80-transfer, 81-transfer-restart, 82-transfer-interrupted: first sync, app and pod restart, edits on both sides, deletions, automatic run, embedded pod with a Community Solid Server). Only while the app is open; access rules are not synced.

Drag and drop with Pod Archive: questions, proof of identity and copying checked by tests/archive.test.ts and the Rust tests in archive_link; in the window against a stand-in archive and the embedded test pod (e2e 60-archive through `e2e/archive/run.sh`, all 44 steps), including files from Finder (into folders, and on a contact's photo), the profile card staying unchanged, dark mode and dropping without a login. With the real Pod Archive test build and a second test account (`e2e/archive/run-real.sh`, also with COPIES=1 and WRONG_KEY=1): proof of identity, a wrong key, an offer nobody accepts, a folder with subfolders and rules there and back, a folder that has some of the files, cancelling halfway, and rules that name files next to them. A script takes the place of the drop on Pod Archive there. Not tested yet: dragging by hand between the two windows, and files on the tools of a meeting in the window.
