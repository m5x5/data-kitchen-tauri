/**
 * The app's UI described in RDF (ui:Menu, ui:Plugin, positioned schema:ListItem), read from and
 * written to the same files as Data Kitchen. Edits change only the triples they are about, so
 * everything this app does not know in a file survives a save.
 */
import {
  a, docOf, fragOf, graphOf, keyOf, lit, mint, NS, parseTurtle, rdf, sym, toTurtle, value, values,
  type Graph, type Node, type ParsedDoc, type Prefixes,
} from './rdf'

export type Kind = 'menu' | 'link' | 'component' | 'command' | 'unknown'

/** A menu entry or catalog entry. */
export interface Entry {
  iri: string
  kind: Kind
  label: string
  icon: string | null
  description: string | null
  publisher: string | null
  topics: string[]
  /** schema:url: the page of a link, the module of a component, the fragment of a command. */
  url: string | null
  /** schema:additionalProperty name/value pairs. */
  params: [string, string][]
  /** Local name of a ui:Region (Tab, Window, Modal, …), or null. */
  region: string | null
  shape: string | null
  data: string[]
  help: string | null
  source: string | null
}
/** An entry at a place in a menu. `key` identifies the place (the same entry can be in many). */
export interface Item extends Entry {
  key: string
  menu: string
  children?: Item[]
}

const U = NS.ui
const S = NS.schema
const KINDS: Record<string, Kind> = { [U + 'Link']: 'link', [U + 'Component']: 'component', [U + 'Command']: 'command', [U + 'Menu']: 'menu' }

export interface Snapshot { statements: any[] }

export class UiModel {
  graph: Graph = rdf().graph()
  private prefixes = new Map<string, Prefixes>()

  /** Load documents (address → Turtle). Throws "<file>: <reason>" on a file that does not parse. */
  static from(docs: Record<string, string>): UiModel {
    const m = new UiModel()
    for (const [uri, text] of Object.entries(docs)) m.addDoc(uri, text)
    return m
  }

  addDoc(uri: string, text: string): void {
    let doc: ParsedDoc
    try {
      doc = parseTurtle(text, uri)
    } catch (e) {
      throw new Error(`${uri.split('/').pop()}: ${(e as Error).message ?? e}`)
    }
    this.prefixes.set(uri, doc.prefixes)
    for (const st of doc.statements) this.graph.add(st.subject, st.predicate, st.object, sym(uri))
  }

  docs(): string[] {
    return [...this.prefixes.keys()]
  }

  /** Documents that menu members live in and that are not loaded yet. */
  missingDocs(): string[] {
    const out = new Set<string>()
    for (const st of this.graph.statementsMatching(undefined, sym(S + 'itemListElement'))) {
      const member = this.graph.any(st.object, sym(S + 'item')) ?? st.object
      if (member.termType === 'NamedNode' && !this.graph.any(member, a()) && !this.prefixes.has(docOf(member.value))) out.add(docOf(member.value))
    }
    return [...out]
  }

  statementsOf(doc: string): any[] {
    return this.graph.statementsMatching(undefined, undefined, undefined, sym(doc))
  }
  turtle(doc: string): Promise<string> {
    return toTurtle(doc, this.statementsOf(doc), this.prefixes.get(doc) ?? {})
  }

  // ---------- history ----------
  snapshot(): Snapshot {
    return { statements: this.graph.statements.slice() }
  }
  restore(s: Snapshot): void {
    this.graph = graphOf(s.statements)
  }
  /** Replace one document's content (restore defaults, reload). */
  replaceDoc(uri: string, text: string): void {
    parseTurtle(text, uri) // throws before anything is removed
    this.graph = graphOf(this.graph.statements.filter((st: any) => st.why.value !== uri))
    this.addDoc(uri, text)
  }

  // ---------- reading ----------
  entry(iri: string): Entry {
    const g = this.graph
    const n = sym(iri)
    const types = values(g, n, NS.rdf + 'type')
    const declared = value(g, n, S + 'additionalType')
    const kind = types.includes(U + 'Menu') ? 'menu' : KINDS[declared ?? ''] ?? types.map((t) => KINDS[t]).find(Boolean) ?? 'unknown'
    const params = g.each(n, sym(S + 'additionalProperty')).map((p: Node) => [value(g, p, S + 'name') ?? '', value(g, p, S + 'value') ?? ''] as [string, string]).filter(([k]: [string, string]) => k)
    const region = value(g, n, U + 'region') ?? params.find(([k]: [string, string]) => k === 'region')?.[1] ?? null
    const collections = g.each(undefined, sym(NS.skos + 'member'), n).map((c: Node) => value(g, c, NS.skos + 'prefLabel')).filter(Boolean)
    return {
      iri,
      kind,
      label: value(g, n, U + 'label') ?? (fragOf(iri) || iri),
      icon: value(g, n, U + 'icon'),
      description: value(g, n, S + 'description') ?? value(g, n, NS.rdfs + 'comment'),
      publisher: value(g, n, NS.dct + 'publisher'),
      topics: [...new Set<string>([...collections, ...values(g, n, S + 'keywords')])].sort(),
      url: value(g, n, S + 'url'),
      params,
      region: region ? (region.includes('#') ? fragOf(region) : region) : null,
      shape: value(g, n, NS.dct + 'conformsTo'),
      data: values(g, n, NS.dct + 'references'),
      help: value(g, n, S + 'softwareHelp'),
      source: value(g, n, NS.dct + 'source'),
    }
  }

  has(iri: string): boolean {
    return !!this.graph.any(sym(iri), a())
  }

  /** Members of a menu in order: positioned ones first, then unpositioned ones in file order. */
  private places(menu: string): { place: Node; member: Node; wrapped: boolean }[] {
    const g = this.graph
    return g.statementsMatching(sym(menu), sym(S + 'itemListElement'))
      .map((st: any) => {
        const member = g.any(st.object, sym(S + 'item'))
        const pos = member ? Number(value(g, st.object, S + 'position') ?? Infinity) : Infinity
        return { place: st.object, member: member ?? st.object, wrapped: !!member, pos: Number.isNaN(pos) ? Infinity : pos }
      })
      .sort((x: any, y: any) => (x.pos === y.pos ? 0 : x.pos - y.pos))
  }

  items(menu: string, seen: string[] = []): Item[] {
    return this.places(menu).map(({ place, member }) => {
      const e = this.entry(member.value)
      const item: Item = { ...e, key: keyOf(place), menu }
      // A menu that contains itself (a hand-edited file) must not loop.
      if (e.kind === 'menu') item.children = [...seen, menu].includes(e.iri) ? [] : this.items(e.iri, [...seen, menu])
      return item
    })
  }

  /** All catalog entries (the members of the list, and entries of its file missing in the list), by label. */
  catalog(list: string): Entry[] {
    const iris = new Set<string>(this.places(list).map((p) => p.member.value))
    for (const st of this.graph.statementsMatching(undefined, a(), sym(U + 'Plugin'), sym(docOf(list)))) iris.add(st.subject.value)
    return [...iris].map((iri) => this.entry(iri)).sort((x, y) => x.label.localeCompare(y.label, 'en', { sensitivity: 'base' }))
  }

  /** The catalog entry made from a manifest (menus may name the manifest instead of the entry). */
  canonical(iri: string): string {
    return iri.includes('#') ? iri : this.graph.any(undefined, sym(NS.dct + 'source'), sym(iri))?.value ?? iri
  }

  /** Which menus each catalog entry is in (entry → menu addresses). */
  usage(roots: string[]): Map<string, string[]> {
    const out = new Map<string, string[]>()
    const walk = (items: Item[]) => {
      for (const i of items) {
        if (i.children) walk(i.children)
        else { const iri = this.canonical(i.iri); out.set(iri, [...(out.get(iri) ?? []), i.menu]) }
      }
    }
    for (const r of roots) walk(this.items(r))
    return out
  }

  // ---------- editing ----------
  private docOfMenu(menu: string): Node {
    return this.graph.statementsMatching(sym(menu), a())[0]?.why ?? sym(docOf(menu))
  }
  private remove(...pattern: any[]): void {
    this.graph.removeMatches(...pattern)
  }

  /** Give the members of a menu positions 1…n in this order; unpositioned members get a list item. */
  private renumber(menu: string, order: Node[]): void {
    const g = this.graph
    const doc = this.docOfMenu(menu)
    order.forEach((place, i) => {
      let node = place
      if (!g.any(place, sym(S + 'item'))) {
        node = sym(mint(g, docOf(menu), `${fragOf(menu)}-${fragOf(place.value) || 'item'}`))
        this.remove(sym(menu), sym(S + 'itemListElement'), place)
        g.add(sym(menu), sym(S + 'itemListElement'), node, doc)
        g.add(node, a(), sym(S + 'ListItem'), doc)
        g.add(node, sym(S + 'item'), place, doc)
      }
      const now = value(g, node, S + 'position')
      if (now !== String(i + 1)) {
        this.remove(node, sym(S + 'position'))
        g.add(node, sym(S + 'position'), lit(String(i + 1), NS.xsd + 'integer'), doc)
      }
    })
  }

  private place(menu: string, key: string): Node {
    const p = this.places(menu).find((x) => keyOf(x.place) === key)
    if (!p) throw new Error('This entry is no longer in the menu')
    return p.place
  }
  private insertAt(menu: string, place: Node, index: number): void {
    const order = this.places(menu).map((p) => p.place).filter((p) => !p.equals(place))
    order.splice(Math.max(0, Math.min(index, order.length)), 0, place)
    this.renumber(menu, order)
  }

  /** Put an entry into a menu. Returns the key of the new place. */
  add(menu: string, iri: string, index = Infinity): string {
    if (this.places(menu).some((p) => p.member.value === iri)) throw new Error(`“${this.entry(iri).label}” is already in “${this.entry(menu).label}”`)
    const g = this.graph
    const doc = this.docOfMenu(menu)
    const node = sym(mint(g, docOf(menu), `${fragOf(menu)}-${fragOf(iri) || iri.split('/').pop()!.replace(/\.\w+$/, '')}`))
    g.add(sym(menu), sym(S + 'itemListElement'), node, doc)
    g.add(node, a(), sym(S + 'ListItem'), doc)
    g.add(node, sym(S + 'item'), sym(iri), doc)
    this.insertAt(menu, node, index)
    return keyOf(node)
  }

  /** Move a place inside its menu or into another one. `index` counts without the moved entry. */
  move(from: string, key: string, to: string, index: number): string {
    const g = this.graph
    if (from === to) {
      this.insertAt(to, this.place(from, key), index)
      return key
    }
    const found = this.places(from).find((x) => keyOf(x.place) === key)
    if (!found) throw new Error('This entry is no longer in the menu')
    const member = found.member.value
    if (this.entry(member).kind === 'menu' && (member === to || this.contains(member, to))) throw new Error('A menu cannot be moved into itself')
    if (this.places(to).some((p) => p.member.value === member)) throw new Error(`“${this.entry(member).label}” is already in “${this.entry(to).label}”`)
    const crossesDocs = !this.docOfMenu(from).equals(this.docOfMenu(to))
    if (crossesDocs && docOf(member) === docOf(from) && this.entry(member).kind === 'menu') throw new Error('A menu can only be moved inside the tabs')
    if (!found.wrapped || crossesDocs) {
      this.detach(from, found.place, found.wrapped)
      return this.add(to, member, index)
    }
    this.remove(sym(from), sym(S + 'itemListElement'), found.place)
    g.add(sym(to), sym(S + 'itemListElement'), found.place, this.docOfMenu(to))
    this.renumber(from, this.places(from).map((p) => p.place))
    this.insertAt(to, found.place, index)
    return key
  }

  private contains(menu: string, target: string): boolean {
    return this.items(menu).some((i) => i.kind === 'menu' && (i.iri === target || this.contains(i.iri, target)))
  }
  private detach(menu: string, place: Node, wrapped: boolean): void {
    this.remove(sym(menu), sym(S + 'itemListElement'), place)
    if (wrapped) this.remove(place)
    this.renumber(menu, this.places(menu).map((p) => p.place))
  }

  /** Take an entry out of a menu. A removed submenu goes with its places; catalog entries stay. */
  removeItem(menu: string, key: string): void {
    const found = this.places(menu).find((x) => keyOf(x.place) === key)
    if (!found) return
    this.detach(menu, found.place, found.wrapped)
    const iri = found.member.value
    if (this.entry(iri).kind === 'menu' && !this.graph.any(undefined, sym(S + 'item'), sym(iri))) {
      for (const p of this.places(iri)) this.removeItem(iri, keyOf(p.place))
      this.remove(sym(iri))
    }
  }

  addMenu(parent: string, label: string, index = Infinity): string {
    const g = this.graph
    const doc = this.docOfMenu(parent)
    const iri = mint(g, docOf(parent), label)
    g.add(sym(iri), a(), sym(U + 'Menu'), doc)
    g.add(sym(iri), sym(U + 'label'), lit(label), doc)
    this.add(parent, iri, index)
    return iri
  }

  /** Change the label of a menu or an entry (an entry keeps one label for all the places it is in). */
  rename(iri: string, label: string): void {
    const st = this.graph.statementsMatching(sym(iri), sym(U + 'label'))[0]
    const doc = st?.why ?? this.docOfMenu(iri)
    this.remove(sym(iri), sym(U + 'label'))
    this.graph.add(sym(iri), sym(U + 'label'), lit(label), doc)
  }

  /** Set (or remove, with null) one name/value parameter of an entry. */
  setParam(iri: string, name: string, v: string | null): void {
    const g = this.graph
    const doc = this.docOfMenu(iri)
    const node = g.each(sym(iri), sym(S + 'additionalProperty')).find((p: Node) => value(g, p, S + 'name') === name)
    if (node) {
      this.remove(node, sym(S + 'value'))
      if (v === null) {
        this.remove(node)
        this.remove(sym(iri), sym(S + 'additionalProperty'), node)
      } else g.add(node, sym(S + 'value'), lit(v), doc)
    } else if (v !== null) {
      const b = rdf().blankNode()
      g.add(sym(iri), sym(S + 'additionalProperty'), b, doc)
      g.add(b, sym(S + 'name'), lit(name), doc)
      g.add(b, sym(S + 'value'), lit(v), doc)
    }
  }

  /** File an entry under exactly these topics (skos:Collection), creating collections as needed. */
  setTopics(iri: string, topics: string[], catalogDoc: string): void {
    const g = this.graph
    this.remove(undefined, sym(NS.skos + 'member'), sym(iri))
    const doc = sym(catalogDoc)
    // An entry that also names its topics itself (schema:keywords) keeps doing so.
    const own = g.statementsMatching(sym(iri), sym(S + 'keywords'))[0]?.why
    if (own) {
      this.remove(sym(iri), sym(S + 'keywords'))
      for (const t of topics) g.add(sym(iri), sym(S + 'keywords'), lit(t), own)
    }
    for (const t of topics) {
      let c = g.statementsMatching(undefined, sym(NS.skos + 'prefLabel')).find((st: any) => st.object.value === t && g.holds(st.subject, a(), sym(NS.skos + 'Collection')))?.subject
      if (!c) {
        c = sym(mint(g, catalogDoc, 'Topic-' + t))
        g.add(c, a(), sym(NS.skos + 'Collection'), doc)
        g.add(c, sym(NS.skos + 'prefLabel'), lit(t), doc)
      }
      g.add(c, sym(NS.skos + 'member'), sym(iri), doc)
    }
  }

  /** Copy a new entry (a manifest or a form draft) into the catalog. Returns its address there. */
  addEntry(from: Graph, subject: string, list: string, source: string | null): string {
    const g = this.graph
    const catalogDoc = docOf(list)
    const doc = sym(catalogDoc)
    const label = value(from, sym(subject), U + 'label')?.trim()
    if (!label) throw new Error('The plugin needs a label')
    const url = value(from, sym(subject), S + 'url')
    const twin = this.catalog(list).find((e) => e.url === url && e.kind === 'link')
    if (url && twin) throw new Error(`“${twin.label}” with this address is already in the catalog`)
    const iri = mint(g, catalogDoc, label)
    const copy = (s: Node, to: Node, depth: number) => {
      for (const st of from.statementsMatching(s)) {
        if (st.object.termType === 'BlankNode' && depth < 5) {
          const b = rdf().blankNode()
          g.add(to, st.predicate, b, doc)
          copy(st.object, b, depth + 1)
        } else g.add(to, st.predicate, st.object, doc)
      }
    }
    copy(sym(subject), sym(iri), 0)
    if (source && !g.any(sym(iri), sym(NS.dct + 'source'))) g.add(sym(iri), sym(NS.dct + 'source'), sym(source), doc)
    this.add(list, iri)
    return iri
  }

  /** Delete a catalog entry with its places in all menus (only offered for entries the user added). */
  deleteEntry(iri: string): void {
    const g = this.graph
    for (const st of g.statementsMatching(undefined, sym(S + 'item'), sym(iri)).slice()) {
      for (const m of g.each(undefined, sym(S + 'itemListElement'), st.subject)) this.detach(m.value, st.subject, true)
    }
    for (const m of g.each(undefined, sym(S + 'itemListElement'), sym(iri))) this.detach(m.value, sym(iri), false)
    this.remove(undefined, sym(NS.skos + 'member'), sym(iri))
    for (const p of g.each(sym(iri), sym(S + 'additionalProperty'))) if (p.termType === 'BlankNode') this.remove(p)
    this.remove(sym(iri))
  }
}
