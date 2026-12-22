/** The five SolidOS apps: their documents on the pod, made from Data Kitchen's templates on request. */
import { DK, docOf } from './rdf'
import { shipped } from './files'
import { SOLIDOS_APPS } from './resolve'
import type { Fetch } from './storage'

export type SolidosApp = (typeof SOLIDOS_APPS)[number]
export const APPS: Record<SolidosApp, { title: string; what: string; extra: string[] }> = {
  contacts: { title: 'Address book', what: 'People and groups', extra: ['people.ttl', 'groups.ttl'] },
  chat: { title: 'Chat', what: 'A room whose messages are kept on your pod', extra: [] },
  meetings: { title: 'Meeting', what: 'Agenda, notes and tools for one meeting', extra: [] },
  notes: { title: 'Notes', what: 'A notepad several people can write in', extra: [] },
  tasks: { title: 'Tasks', what: 'A tracker for tasks and issues', extra: ['state.ttl'] },
}

/**
 * Data Kitchen's template for tasks uses another namespace (…/wf#) than SolidOS (…/wf/flow#), which
 * then shows a plain table. This is what SolidOS itself writes for a new tracker,
 * plus its states.
 */
const TRACKER: Record<string, string> = {
  'index.ttl': `@prefix wf: <http://www.w3.org/2005/01/wf/flow#> .
@prefix dc: <http://purl.org/dc/elements/1.1/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .

<#this> a wf:Tracker ;
    dc:title "Tasks" ;
    dc:author </dk-pod/profile/card#me> ;
    dc:created "2026-07-05T12:00:00Z"^^xsd:dateTime ;
    wf:issueClass wf:Task ;
    wf:initialState wf:Open ;
    wf:assigneeClass foaf:Person ;
    wf:stateStore <state.ttl> .

# The states a task can have, so the tracker does not depend on loading the vocabulary.
wf:Task a rdfs:Class ; rdfs:label "task" ; owl:disjointUnionOf ( wf:Open wf:Closed ) .
wf:Open a rdfs:Class ; rdfs:label "open" ; rdfs:subClassOf wf:Task .
wf:Closed a rdfs:Class ; rdfs:label "closed" ; rdfs:subClassOf wf:Task .
`,
  'state.ttl': `@prefix wf: <http://www.w3.org/2005/01/wf/flow#> .

<index.ttl#this> wf:stateStore <> .
`,
}

/** The files of a new app: the shipped templates with the user as author and the current time. */
export function appFiles(app: SolidosApp, webId: string, now = new Date()): { name: string; turtle: string }[] {
  if (!/^https?:\/\/[^\s<>"{}|\\^`]+$/.test(webId)) throw new Error('Your WebID is not a web address')
  const read = (name: string) => {
    const t = app === 'tasks' ? TRACKER[name] : shipped(`${DK}solidos-apps/${app}/${name}`)
    if (t === null) throw new Error(`The template ${app}/${name} is missing`)
    return t.replaceAll('</dk-pod/profile/card#me>', `<${webId}>`).replace(/"\d{4}-\d\d-\d\dT[\d:]+Z"\^\^xsd:dateTime/g, `"${now.toISOString().replace(/\.\d+Z$/, 'Z')}"^^xsd:dateTime`)
  }
  // The index comes last: once it is there, the app counts as created.
  return [...APPS[app].extra, 'index.ttl'].map((name) => ({ name, turtle: read(name) }))
}

/** Create the documents next to `index`. Never replaces a file that exists. */
export async function createApp(app: SolidosApp, index: string, webId: string, fetch: Fetch): Promise<void> {
  const folder = new URL('./', docOf(index)).href
  for (const f of appFiles(app, webId)) {
    const url = f.name === 'index.ttl' ? docOf(index) : folder + f.name
    const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/turtle', 'If-None-Match': '*' }, body: f.turtle })
    if (r.ok || r.status === 412) continue // 412: already there
    if (r.status === 401 || r.status === 403) throw new Error('Your login may not write there.')
    throw new Error(`The pod answered ${r.status} for ${f.name}.`)
  }
}

export type AppState = 'there' | 'missing' | 'locked' | 'offline'
export async function stateOf(uri: string, fetch: Fetch): Promise<AppState> {
  try {
    const r = await fetch(docOf(uri), { headers: { Accept: 'text/turtle' }, cache: 'no-store' })
    return r.ok ? 'there' : r.status === 404 ? 'missing' : r.status === 401 || r.status === 403 ? 'locked' : 'offline'
  } catch { return 'offline' }
}

// ---------- dokieli ----------
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
/** An empty article that loads the dokieli editor from dokie.li when it is opened as a web page. */
export function dokieliArticle(title: string): string {
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="utf-8" />
    <title>${esc(title)}</title>
    <meta content="width=device-width, initial-scale=1" name="viewport" />
    <link href="https://dokie.li/media/css/basic.css" media="all" rel="stylesheet" title="Basic" />
    <link href="https://dokie.li/media/css/dokieli.css" media="all" rel="stylesheet" />
    <script src="https://dokie.li/scripts/dokieli.js"></script>
  </head>
  <body about="" prefix="schema: http://schema.org/ dcterms: http://purl.org/dc/terms/" typeof="schema:CreativeWork">
    <main>
      <article about="" typeof="schema:Article">
        <h1 property="schema:name">${esc(title)}</h1>
        <div datatype="rdf:HTML" property="schema:description"><p></p></div>
      </article>
    </main>
  </body>
</html>
`
}
export function articleFile(title: string): string {
  return (title.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60) || 'article') + '.html'
}
