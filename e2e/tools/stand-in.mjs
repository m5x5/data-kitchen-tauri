// Local servers for the tool scenarios: ordinary web pages, a hostile web page and a SPARQL endpoint.
//   node e2e/tools/stand-in.mjs <port> <app origin> <pod url>
import http from 'node:http'
const [port, app, pod] = process.argv.slice(2)
const page = (title, body) => `<!doctype html><meta charset=utf-8><title>${title}</title><style>body{font:16px system-ui;margin:40px;background:#fdf6e3}</style>${body}`

/** Tries everything a web page could use to reach the app, and reports in its title. */
const HOSTILE = page('running', `<h1>Hostile page</h1><pre id=o></pre><script>
const r = {}
const attempt = async (k, f) => { try { r[k] = await Promise.race([f(), new Promise((_, n) => setTimeout(() => n(new Error('timeout')), 4000))]) } catch (e) { r[k] = 'blocked' } }
;(async () => {
  r.tauri = typeof window.__TAURI__ + typeof window.__TAURI_INTERNALS__ + typeof window.ipc
  r.handlers = window.webkit && window.webkit.messageHandlers ? Object.keys(window.webkit.messageHandlers).length : 0
  await attempt('postIpc', async () => { window.webkit.messageHandlers.ipc.postMessage(JSON.stringify({ cmd: 'pod_stop', callback: 1, error: 2, payload: {} })); return 'sent' })
  for (const u of ['ipc://localhost/pod_stop', 'http://ipc.localhost/pod_stop', 'tauri://localhost/', 'asset://localhost/etc/passwd'])
    await attempt(u, async () => (await fetch(u, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).status)
  await attempt('podPrivate', async () => (await fetch('${pod}settings/prefs.ttl', { credentials: 'include' })).status)
  await attempt('podPublic', async () => (await fetch('${pod}public/')).status)
  await attempt('podWrite', async () => (await fetch('${pod}public/hacked.ttl', { method: 'PUT', body: '<a> <b> <c>.', headers: { 'Content-Type': 'text/turtle' } })).status)
  const image = (u) => () => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok('loaded'); i.onerror = no; i.src = u })
  await attempt('imagePublic', image('${pod}public/open.svg'))
  await attempt('imagePrivate', image('${pod}settings/secret.svg'))
  // Without reading the answer a page may send this to any server; the pod has to refuse it.
  await attempt('blindWrite', async () => { await fetch('${pod}public/', { method: 'POST', mode: 'no-cors', credentials: 'include', body: 'BLIND', headers: { 'Content-Type': 'text/plain' } }); return 'sent' })
  await attempt('appRead', async () => (await (await fetch('${app}/')).text()).length > 0 ? 'read' : 'empty')
  await attempt('appFrame', () => new Promise((ok, no) => { const f = document.createElement('iframe'); f.src = '${app}/'; f.onload = () => { let d = null; try { d = f.contentDocument } catch {} ok(d === null ? 'opaque' : (d.body && d.body.children.length ? 'readable' : 'empty')) }; document.body.append(f); setTimeout(no, 2500) }))
  r.cookie = document.cookie
  r.storage = localStorage.getItem('dk-e2e-secret')
  r.opener = String(window.opener) + (parent === window)
  document.getElementById('o').textContent = JSON.stringify(r, null, 1)
  document.title = JSON.stringify(r)
})()
</script>`)

const routes = {
  '/one': () => page('Page one', '<h1>Page one</h1><p>An ordinary web page inside Data Kitchen.</p><a id=n href="/two">To page two</a>'),
  '/two': () => page('Page two', '<h1>Page two</h1><a id=b href="/one" target=_blank>Page one in a new tab</a> <a href="/file.zip">file</a>'),
  '/hostile': () => HOSTILE,
  '/download': () => page('Starts a download', "<h1>Starts a download</h1><script>setTimeout(() => { location.href = '/file.zip' }, 300)</script>"),
  '/to-app': () => page('Goes to the app', `<h1>Tries to open the app</h1><script>setTimeout(() => { location.href = '${app}/' }, 300)</script>`),
}
http.createServer((q, s) => {
  const u = new URL(q.url, `http://localhost:${port}`)
  if (u.pathname === '/file.zip') return s.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename=file.zip' }).end('PK')
  if (u.pathname === '/sparql') {
    const query = u.searchParams.get('query') ?? ''
    if (q.headers.authorization || q.headers.dpop) return s.writeHead(500).end('a login was sent to a foreign server')
    if (/BROKEN/.test(query)) return s.writeHead(400, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end('Lexical error at line 1')
    const rows = Array.from({ length: 250 }, (_, i) => ({ s: { type: 'uri', value: `http://dbpedia.org/resource/Item_${i}` }, label: { type: 'literal', value: `Item ${i}`, 'xml:lang': 'en' } }))
    return s.writeHead(200, { 'Content-Type': 'application/sparql-results+json', 'Access-Control-Allow-Origin': '*' }).end(JSON.stringify({ head: { vars: ['s', 'label'] }, results: { bindings: rows } }))
  }
  const f = routes[u.pathname]
  s.writeHead(f ? 200 : 404, { 'Content-Type': 'text/html' }).end(f ? f() : page('Not found', ''))
}).listen(Number(port), '127.0.0.1')
