# Data Kitchen (Tauri)

A desktop Solid data browser for macOS: the SolidOS databrowser (mashlib) in a native window, with
tabs, bookmarks, Solid-OIDC login and an embedded offline pod. A modern port of
[jeff-zucker/data-kitchen](https://github.com/jeff-zucker/data-kitchen) (Electron). Feature parity
with that app and with solid/data-kitchen is tracked in [PARITY.md](PARITY.md).

## Run

Two things have to be in place first: [zeroth-pod](https://github.com/m5x5/zeroth-pod) cloned next to
this folder (with its own `pnpm install`), and the pod server's binary. That server
needs changes to sparq that are not public yet, so for now you can read and test the frontend, but not build the
whole app (see `backend/SIDECAR.md`).

```sh
pnpm install
pnpm tauri dev --no-watch      # dev window; frontend hot-reloads, Rust changes need a restart
pnpm tauri build               # src-tauri/target/release/bundle/macos/Data Kitchen.app (+ .dmg)
```

Tests:

```sh
pnpm test                                   # vitest: URI shortcuts, history, config, issuer discovery, fetch routing, panes, registry
cd src-tauri && cargo test --features e2e   # Rust unit tests + sidecar lifecycle (tests/pod_lifecycle.rs)
scripts/e2e.sh [binary] [scenario…]         # real app, real WKWebView, local test IdP (see below)
scripts/visual.sh <tag> [binary]            # screenshots of chrome + mashlib content, light and dark
scripts/check-release.sh                    # the shipped .app contains no E2E code
```

## Layout

| Path | What |
|---|---|
| `src/main.tsx` | Boot: config, chrome, auth, tabs, menu events, features |
| `src/tabs.ts` | Tabs: one DOM subtree per tab, mashlib `GotoSubject` per tab, history |
| `src/solid.ts` | mashlib access, Solid-OIDC (solid-logic), fetch routing |
| `src/core/` | Pure logic with unit tests: URI shortcuts, history, config, issuer discovery, fetch router, panes |
| `src/ui/kit.tsx` | Shared components (Button, IconButton, Pill, Input, Textarea, Switch, Segmented, Dialog, Popover, Menu, Tab, Section, Card, …) |
| `src/ui/` | App chrome: tab strip, toolbar, address bar, bookmarks bar, banners, login dialog, pod panel, account menu |
| `src/features/<id>/` | Pages and tools (see "Adding a feature") |
| `src/e2e/runner.ts` | In-app E2E scenario runner (only active in E2E builds) |
| `src-tauri/src/` | Rust: window, menu, config store, sidecar pod manager, CORS-less GET proxy, E2E support |
| `backend/` | About the embedded pod server (`SIDECAR.md`), seed scripts, test login provider |

## Adding a feature

Every page or tool is a folder `src/features/<id>/index.tsx` that default-exports
`defineFeature({...})` (`src/features/types.ts`):

```tsx
import { Map } from 'lucide-preact'
import { Page, PageTitle } from '../../ui/kit'
import { defineFeature } from '../types'

function JourneyPage() { return <Page><PageTitle>Journey</PageTitle>…</Page> }

export default defineFeature({
  id: 'journey',                       // page address kitchen:journey, menu id feature:journey
  title: 'User journey',
  icon: Map,
  page: JourneyPage,                   // optional: a page shown in a tab
  menu: { accelerator: 'CmdOrCtrl+Shift+J' }, // optional: Tools menu entry (default: open the page)
  init: () => { /* optional, runs once at start-up */ },
})
```

`src/features/registry.ts` finds the folder with `import.meta.glob`, registers `kitchen:<id>`,
adds a native **Tools** menu entry (non-builtin features), shows a card on the start page and routes
the menu click. No shared file needs editing, so features can be built in parallel. Use the
components in `src/ui/kit.tsx` and the colour tokens (`bg-bg`, `bg-chrome`, `text-muted`,
`border-border`, `text-accent`, `bg-accent-soft`, `text-ok/warn/bad`, …) instead of new CSS. The
built-in pages (start, bookmarks, settings, help, about) are features too (`builtin: true`).

## Accounts

`src/features/accounts/` and `src-tauri/src/accounts/`. Several WebIDs can be logged in at once: the
page's normal Solid-OIDC login (one at a time) plus any number of *remembered* logins. Features use
the exported object, never a session directly:

```ts
import { accounts } from '../accounts/accounts'
accounts.list(); accounts.active(); accounts.subscribe(fn) // → unsubscribe
accounts.pods()              // known pods, each with the account that answers it (or null)
accounts.accountFor(url)     // who answers this address; null = anonymous
accounts.fetchFor(webId)     // fetch as that account inside its pods; reads elsewhere are anonymous, writes refused
accounts.fetch(url, init)    // picks the account by address (what the SolidOS store uses)
```

- **Which account answers which pod** (`routing.ts`): the longest matching pod prefix wins; a choice
  made under "Pod locations" beats the default; the active account breaks ties (e.g. the embedded
  pod, which trusts several). A pod assigned to an account that is logged out is read anonymously,
  never as somebody else.
- **A login is only sent to its own pods.** solid-logic would attach the token to every address;
  `solid.ts` replaces that. A resource on somebody else's server that is shared with you therefore
  answers 401 until you choose an account for that pod (account menu, "Choose the account for this
  pod…").
- **Remembered logins** are client credentials created through the account API of Community Solid
  Server 7 or newer. The password is used once by Rust and not stored. The credential is in the
  Keychain (service `dev.mpeters.datakitchen.logins`; with `DK_DATA_DIR` a separate service per data
  dir). Token and DPoP key exist only in Rust memory; `accounts_fetch` checks pod and redirects again.
- **Forget** needs the account password, because the provider only revokes a credential for a
  logged-in account. The app then checks that the credential is refused. If revoking fails, nothing
  is deleted; "Remove from this Mac only" is a separate button.

`scripts/e2e-accounts.sh <debug e2e binary>` tests all of this with two accounts at the test provider.

## Tools
| Folder | What it does | Notes |
|---|---|---|
| `src/features/context-menu` | own menu on links, databrowser items and the page | `model.ts` decides target and entries |
| `src/features/query` | SPARQL on endpoints, documents, folders | documents run in a worker (Oxigraph, WASM); foreign endpoints never get the login |
| `src/features/web`, `src-tauri/src/web.rs`, `src-tauri/src/web/` | web pages in a tab | own data store, no app commands, no access to this computer or the local network; see "Web pages in a tab" |
| `src/features/editors`, `src-tauri/src/editors.rs` | edit in Mac apps | private files (0700/0600) in `<data>/edits`; only apps picked in the system panel, started as `/usr/bin/open -a <app> <file>` without a shell; upload with `If-Match` |
| `src/features/graph` | RDF graph, Markdown, Mermaid | output goes through DOMPurify into a shadow root; Mermaid `securityLevel: strict` |
| `src/features/settings-rdf` | settings as Turtle | copy in `config.ttl`; import never takes passwords, programs, panes, pod owner or trusted providers |
| `src/features/appearance` | text size | page zoom of the window, `config.textZoom` |
| `src/features/transfer` | copy, move and sync between pods | see below |
| `src/features/notes` | notes on this window (⌘⇧A) with `../annotate-widget` | only while the pod inbox bridge answers on 127.0.0.1:4790; project `data-kitchen`; stores the tab's address without its query and the marked text; unsent notes wait in `localStorage` (readable); never in E2E builds, whose test names a stand-in (`scripts/e2e-notes.sh`); switch in Settings; not on web page tabs |
| `bin/dk-curl` | curl for the embedded pod | anonymous only, see the comment in the file |

`scripts/e2e-tools.sh <debug e2e binary>` checks all of them in the real app window. `scripts/e2e-web.sh` checks
the isolation of web tabs (38) and of outside content in the main window (39).

### Web pages in a tab

`src-tauri/src/web.rs` holds the rules (`decide`, `Gate`) and an interface with two backends:

| | `web/native.rs` | `web/child.rs` |
|---|---|---|
| What | a plain `WKWebView` | a Tauri child webview (`Window::add_child`) |
| Used on | macOS | Windows and Linux; on macOS only in builds with the cargo feature `web-child` and `DK_WEB_BACKEND=child` |
| State | tested (`scripts/e2e-web.sh <binary>`) | tested on macOS and in CI on Ubuntu 22.04 (`scripts/e2e-web.sh <binary> child`); **the Windows part has never been compiled or run** |

- **Blocked addresses** (`web/block.rs`): loopback in every spelling, private, link-local and CGNAT ranges, names without a dot, and names under `.localhost`, `.local`, `.internal`, `.lan`, `.home`, `.home.arpa`, `.intranet` and `.ts.net`. That holds for the page, frames, forms, scripts, images, fetch, WebSockets, workers and redirects. WebRTC is off, because content rules do not cover it. The tab says when something was blocked.
- **Local addresses you open yourself** work, and such a page may load from its own host only (any port except the app's). A public page can never lead there, also not by a redirect.
- **Not covered:** a public name that resolves to a local address (DNS rebinding, or a wildcard name that points to 127.0.0.1): the rules see names, not addresses. A public http frame inside a local page you opened can reach that page's host.
- Camera, microphone and location are refused, pop-ups need a click, downloads go to the default browser, developer tools exist only in debug builds. All web tabs share one store, so logins last.
- Tauri's `unstable` feature, needed for child webviews, builds the main window differently. The released Mac app is therefore built without it (`scripts/check-release.sh` checks). `src-tauri/src/mainwin.rs` hides the difference from the commands.

| Child webviews | Missing compared to the Mac backend |
|---|---|
| all | Tauri's `ipc:` address exists in these pages too; it refuses every call without the app's key (error 500), while the Mac backend has no such address. Tauri does not say whether a request comes from a frame or whether a page failed to load (a time limit stands in); it gives no reason for a blocked request inside a page, so the note appears only for frames and navigation; pop-ups and downloads without a click are only limited to two per second (on the Mac WebKit itself asks for the click) |
| Windows | network block through Chromium's `--host-resolver-rules` (from its documentation); each local host you open gets its own data folder; Tauri's IPC script stays in the page and only the permissions refuse it; back and forward are always enabled after the second page |
| Linux | same content rules as on the Mac, WebRTC off by setting; the app asks GTK for X11, so on Wayland it runs through XWayland (set `GDK_BACKEND` to choose otherwise). Tested on an X server only |

### Copy, move and sync between pods

- Right-click a file or folder: "Copy or move to another pod…", or for folders "Keep in sync with another pod…". Code: `src/features/transfer/`; the work itself is done by `migrate()` and `syncFolders()` of zeroth-pod.
- Syncing happens only while the app is open. Access rules and profile cards are not synced.
- The list of synced folders is kept in IndexedDB (`dk-transfer`), which belongs to the address of the page: the dev window (:47390) and the released app (:47391) have separate lists.
- Originals in a synced folder (or around one) cannot be removed, also when that sync is paused: it would delete them on the other side. While originals are removed no sync can be added. Syncs of another origin's list or another app are not known here.
- Files are replaced, removed and synced only on servers that refuse a change when `If-Match` or `If-None-Match` is not met (tried once per server until the app ends), and only with a strong ETag.
- An empty `data-kitchen-check-<uuid>.txt` is created for a moment to find out whether two addresses lead to the same folder, and whether the server keeps to conditions. Its address is stored first; if the app ends in between, exactly that file is removed at a later start or login. Copies and syncs ignore files with such a name.
- Known limits: a sync can only be set up, and originals can only be removed while a sync exists, when every folder in them can be listed. A sync whose login is missing or whose server does not answer therefore blocks every removal until it can be reached or is stopped. When originals are removed, each copy is checked right before; a change of the copy in the time of that one request is not noticed.
- Single deletions go to the other side without a question. A sync asks first when a whole folder is gone, when a side is empty, or when at least 5 files and a third of all are gone.
- Tests: `tests/transfer-*`; e2e `80-transfer`, `81-transfer-restart` and `82-transfer-interrupted` (cancel, logout, account switch, 2,000 files) with `e2e/transfer/run.sh <debug binary>`. 82 needs the independent checker that this script starts (`e2e/transfer/helper.mjs`).
- The local pod gives files written in one session a new ETag at the next start. zeroth-pod therefore compares the content before it takes a new ETag for an edit (checked in `81-transfer-restart`). A cancelled sync keeps its record of what it copied (needs zeroth-pod ee052a2 or newer).

## Decisions

- **Tauri v2 + system WKWebView** instead of Electron: a ~20 MB app instead of ~250 MB.
- **Window origin `http://localhost:47391`** (tauri-plugin-localhost) in release, so Solid-OIDC
  redirect URIs are ordinary http(s) URLs and the session survives restarts (refresh token in
  IndexedDB, restored with `checkUser()` without a redirect). Dev: `http://localhost:47390`
  (Vite). `DK_PORT` changes the release port.
- **mashlib 3.1.2 as its prebuilt UMD bundle** under `/mashlib/`, one document, one DOM subtree per
  tab (`GotoSubject` with a per-tab table), not one webview per tab: fast tab switches, one store,
  one session.
- **Tailwind CSS v4 without global preflight.** Cascade layers, lowest first: `mashlib` (mash.css,
  wrapped by `vite.config.ts` into `mash-layered.css`), `mashlib-theme` (a dark theme for
  SolidOS content), then Tailwind's `theme`, `base`, `components`, `utilities`. So our utilities win
  over mashlib's global element rules (e.g. its 44 px `button` touch target), and only elements
  under `.dk-ui` (chrome, overlays, internal pages) get a reset — SolidOS content keeps its look.
  The Tailwind palette is replaced by the app's tokens (`@theme inline` in `src/styles.css`).
  Class scanning is limited to `src/` and `index.html` (`source(none)` plus `@source`): automatic
  detection also walked `src-tauri/target*` and `public/mashlib` and made `pnpm build` take ~50 s
  instead of ~4 s.
- **Session restore never gives up silently.** solid-logic stops waiting for the refresh-token
  restore after 5 s, and a reload during the restore aborts it. `src/core/restore.ts` waits for the
  restore still in flight (up to 20 s) and retries once; it never logs out or clears the stored
  session (only "Log out" does). Late successes still update the UI (`sessionStateChange`).
  Covered by `tests/restore.test.ts` and the `reloadDuringRestore` step of E2E scenario 02.
- **Storage discovery without credentials.** `GET /.well-known/solid` is public, but rdflib's long
  `Accept` header and the session's `Authorization`/`DPoP` headers trigger a CORS preflight that
  servers answer with 405 on that route. The fetch router sends it with only a safelisted `Accept`
  and no credentials, and answers repeated failures from memory for 60 s.
- **Restored tabs keep their titles**: the session state stores each tab's last title, so
  background tabs (rendered lazily, when first selected) are labelled at once.
- **No font CDN.** mash.css's Google Fonts import is removed; system fonts are used.
- **Preact** (3 kB) instead of React, with lucide icons.
- **Embedded pod: the `sparq-lws-core` sidecar** (see `backend/SIDECAR.md`) on
  `http://127.0.0.1:<port>`, data in the app's data folder, port stable and persisted (stored
  addresses are rebased if it has to move), started/stopped by the app, killed by a kqueue watchdog
  if the app dies, single app instance. No owner/dev mode: writing needs a login at a trusted issuer
  (the public providers by default). A fresh install has no owner (`https://owner.invalid/…`):
  the pod is read-only until the user enters a WebID under Settings → Local pod.
- **No gate token in front of the pod.** The original's local servers have no login, so it guards
  them with a secret per installation (`x-dk-token`, `gate.cjs`). Here the pod checks logins itself:
  private files and every change need the owner's login, also from the terminal; answers go only to
  the app's own window (CORS) and only 127.0.0.1 listens. What remains: **files marked public can
  be read by any program on this Mac**, and a web page could reach them by DNS rebinding (the pod does not
  check the `Host` header), also from a web tab: its block goes by name. A token would have to be on every image, frame and media request SolidOS
  makes, which the web view cannot add. Don't put private things in `public/`.
- **CORS-free fallback in Rust** (`proxy_fetch`): only GET/HEAD, no cookies or credentials, public
  hosts only (private, loopback, CGNAT and .local are refused, also after DNS and redirects), 30 s,
  32 MB. Authenticated pod requests never use it. Switchable in Settings.
- **Runtime panes are off by default**: loading remote JS that runs with your login is a
  deliberate choice in Settings. The shipped list is empty. Panes are added after the built-in
  ones, as pane-loader does in `databrowser.html`, so SolidOS shows a runtime pane first only if
  it is the first that applies or it asks for focus (`shouldGetFocus`); otherwise it is one click
  away in the pane bar. Adding an address while panes are on loads it at once; an address that
  failed is tried again on the next change.
- **Switching a feature off in a build**: `VITE_DK_OFF_FEATURES=archive pnpm exec vite build`
  leaves those feature ids out of the bundle. Used for builds handed out while a feature's tests are
  still red. `e2e` leaves out the test runner. Public downloads are built with `transfer,notes,e2e`
  (`scripts/package-release.sh`). An E2E binary needs the runner: run `pnpm build` again before building one.
- **Neutral defaults.** A fresh install starts on the start page with bookmarks to the local pod
  and a few public resources; no personal pod, login provider or pane list is built in
  (`src/core/config.ts`, `src-tauri/src/store.rs`). An existing `config.json` keeps its values
  (tested in `tests/config.test.ts`).
- **Tests never contact a real pod.** `scripts/e2e.sh` and `scripts/visual.sh` preset a config
  with the home page on the embedded pod (`scripts/e2e-config.py`), and an E2E run fails if
  anything is requested from `*.ts.net`. Scenarios that read a real public profile or open its
  login page are in `e2e/manual/` and run only on request.
- **E2E order.** One `scripts/e2e.sh` call shares one data folder across its scenarios, on
  purpose (02 checks what 01 saved, 41 what 40 saved, 51 what 50 saved). `71-dashboard` tests a
  fresh install and needs its own data folder: run it in a separate call
  (`scripts/e2e.sh <binary> 71-dashboard`), because 50-plugins sets a weather place.
- **Known test problem: `20-files` with an optimized build.** The step "stop a running move" expects to stop
  while files are still being copied. An optimized build is often already deleting the originals by then, so
  the step fails with "source has …" (fewer than 80). No file is lost: all 80 are at the target. It passes with
  debug builds.
- **Opening the pod's folder**: a dedicated command reveals only the embedded pod's data folder
  (path from Rust state). `open_external` allows only http, https and mailto.
- **E2E support is compiled in only with the `e2e` cargo feature** (`scripts/e2e.sh` builds with
  it; `tauri build` does not). It relays requests to the local test IdP (whose test CA the webview
  does not trust, and which must not be added to the keychain) through Rust and answers its login
  form. In debug E2E builds only, `DK_E2E_FRONTEND` can point the window at another local frontend
  build (for before/after screenshots). `scripts/check-release.sh` verifies that the shipped binary
  never reads `DK_E2E` and has no other frontend. The names of the test commands are in every build; they refuse to work.

## Linux

The x86_64 packages (.deb, AppImage) are built and tested by `.github/workflows/linux.yml` on Ubuntu 22.04 and started
there and on 24.04, on a virtual X11 desktop. No real desktop, Wayland session, other distribution or ARM has been tried.

- **Logins.** WebKit on Linux has no Keychain to protect a stored login key, so the login on a provider's own page is held
  in memory only (`src-tauri/src/session-memory.js`) and ends when the app quits or the window reloads. After every scenario,
  `scripts/linux/webdata.py` checks that none is on disk. "Remember…" under
  Accounts keeps an app login in the Secret Service (GNOME Keyring, KWallet, KeePassXC). Without one nothing is remembered.
- **Edit with** takes a `.desktop` file and starts it with `gio launch`.
- **Pod Archive** is a Mac app, so nothing asks for it here.
- **Words and keys**: the frontend is written for the Mac; `scripts/linux/words.ts` replaces names and shortcuts at build time.
  ⌘ becomes Ctrl; the tabs switch with Ctrl+PageUp and Ctrl+PageDown.
- `scripts/linux/desktop.sh <command>` runs any of the test scripts on a virtual desktop with an empty keyring of its own.

## Known limitations

- **SolidOS writes setup data on first login.** solid-logic's `loadPreferences` (called by
  solid-ui and several panes once someone is logged in) creates `settings/prefs.ttl`, type indexes
  and a `pim:preferencesFile` link in the profile card when they are missing
  (`followOrCreateLink`). It does not touch pods that have them. Delaying it until the user changes
  something would mean patching solid-logic internals that mashlib captures at load time; not done.
- **Keychain prompt after updates.** WebKit protects stored login keys (the DPoP key in
  IndexedDB) with a master key in the login keychain, item
  "com.apple.WebKit.WebCrypto.master+<executable name>". Builds are ad-hoc signed, so after every
  update macOS asks before the new build may read it, and WebKit waits for that answer. Two cases:
  - The page is frozen (WebKit asks while restoring the session at start, before the window has
    drawn anything). Seen once, in a re-signed E2E run at 00:51 on 22 Dec, where the page stalled
    before drawing; the cause there is inferred, not proven, and a re-signed run at 07:58 restored
    the session without any prompt. The page cannot say anything then, so Rust
    does: the app answers once its window is drawn, and if the app's page arrived but has not
    answered after 8 s, `src-tauri/src/loadguard.rs` puts a native notice over the window
    ("choose Always Allow"). Only time in which the window is visible and the Mac awake counts
    (hidden windows and sleep throttle timers); the 8 s start again after waking up or becoming
    visible; after the first answer there is no notice for that page load. A page that arrived
    is never reloaded or replaced; the "could not load" page is only for a page that never
    arrived within 20 s. The notice goes away when the app answers. Verified: the logic by unit
    tests (`cargo test --lib loadguard`), no false alarm with the window hidden for 20 s (e2e 01,
    `hideWindow`), and no reload of a page frozen for 14 s (e2e/manual/frozen-start.json, one request for
    the page). Not yet seen: the notice itself in E2E. In both 03 runs the window reported itself
    not visible (occlusion state, likely the locked screen), so by design no time was counted.
  - The page still runs and only the login waits: after 8 s a banner says so and offers "Stop
    waiting" (`src/core/authwait.ts`).

  A stable signing identity would avoid the prompt (open decision). Tests run the binary
  under a per-run name and delete only that name's key afterwards.

See PARITY.md for missing features. Logging in needs the identity provider reachable, and so does
token validation by the local pod.
