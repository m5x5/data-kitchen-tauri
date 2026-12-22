import { CircleHelp, Keyboard } from 'lucide-preact'
import type { ComponentChildren } from 'preact'
import { Code, H2, Page, PageTitle } from '../../ui/kit'
import { defineFeature } from '../types'

function Rows({ rows }: { rows: [ComponentChildren, ComponentChildren][] }) {
  return (
    <table class="w-full text-base">
      <tbody>{rows.map(([a, b], i) => <tr key={i}><td class="w-64 border-b border-border px-2 py-1.5">{a}</td><td class="border-b border-border px-2 py-1.5">{b}</td></tr>)}</tbody>
    </table>
  )
}

function HelpPage() {
  return (
    <Page class="[&_p]:mb-2.5">
      <PageTitle>Data Kitchen Help</PageTitle>
      <p>Data Kitchen is the SolidOS databrowser as a desktop app. Everything you open is shown by SolidOS <em>panes</em>: folders, profiles, contacts, chats, tables and more. The tabs above the content show the available views of a resource.</p>
      <H2>Addresses and shortcuts</H2>
      <Rows rows={[
        [<><Code>./</Code>, <Code>./public/</Code></>, 'The local pod built into the app (works offline)'],
        [<><Code>/</Code>, <Code>/profile/card#me</Code></>, 'Your remote pod (“Remote base” in Settings)'],
        [<Code>~</Code>, 'The home page'],
        [<><Code>@foaf</Code>, <Code>@schema:Person</Code></>, 'A vocabulary or one of its terms'],
        [<Code>dbpedia.org/resource/Berlin</Code>, 'Any address; https is added for you'],
      ]} />
      <H2><Keyboard size={16} />Keyboard</H2>
      <Rows rows={[
        ['⌘L', 'Address bar'], ['⌘T / ⌘W / ⇧⌘T', 'New tab / close tab / reopen closed tab'],
        ['⌘[ / ⌘] / ⌘↑', 'Back / forward / enclosing folder'], ['⌘R', 'Reload (fetches again)'],
        ['⌘D', 'Bookmark this page'], ['⌥⌘1–9', 'Open bookmark 1–9'],
        ['⌥⌘← / ⌥⌘→', 'Previous / next tab'], ['⌘,', 'Settings'], ['⇧⌘P', 'Local pod panel'],
        ['⌘-click a link', 'Open in a new background tab'],
      ]} />
      <H2>Tools</H2>
      <Rows rows={[
        ['Right-click', 'On a link or an item: open it elsewhere, copy, save, query, draw or edit it. Text fields and selected text keep the normal menu.'],
        ['SPARQL query (⇧⌘Y)', 'Ask an endpoint, a document or a folder; “All triples” lists everything. Results can be saved as CSV.'],
        ['Web page', 'Opens an ordinary page in a tab, with its own cookies and no access to the app or your login.'],
        ['External edits', 'Edit a resource in a Mac app you chose in Settings. Each save is uploaded, unless somebody else changed the resource; then you decide.'],
        ['Live graph', 'RDF as a graph, Markdown formatted, Mermaid as a diagram, next to the source.'],
        [<Code>bin/dk-curl ./public/</Code>, 'Read the local pod’s public data in the terminal'],
      ]} />
      <H2>Logging in</H2>
      <p>Log in opens your identity provider's own page (Solid-OIDC); you never type your password into Data Kitchen. After logging in, private resources load and panes can save changes. The session is kept across restarts until you log out.</p>
      <p>As in every SolidOS app, the first login to a pod that has no SolidOS settings yet adds them: a <Code>settings/</Code> folder with <Code>prefs.ttl</Code> and type indexes, and a link to them in your profile card. Pods that already have them are not changed.</p>
      <p>After an update, macOS may ask whether Data Kitchen may use its “WebCrypto Master Key” in your keychain (it protects the stored login). The login waits until you answer; choose “Always Allow”.</p>
      <H2>The local pod</H2>
      <p>The app starts its own small Solid server on 127.0.0.1. Its files live in the app's data folder (plain files, readable without the app). Public parts can be read without logging in; to write, log in with the WebID that owns it (Settings → Local pod). The pod checks login tokens with your identity provider, so writing needs that provider to be reachable.</p>
      <H2>Data without CORS</H2>
      <p>Many linked-data servers (DBpedia, Wikidata, plain Turtle files) do not allow browser apps to read them. When a read fails for that reason, Data Kitchen fetches it once more through the app itself, without any credentials. Writes and logged-in requests never take this path. You can switch it off in Settings.</p>
    </Page>
  )
}

export default defineFeature({ id: 'help', title: 'Help', icon: CircleHelp, page: HelpPage, builtin: true })
