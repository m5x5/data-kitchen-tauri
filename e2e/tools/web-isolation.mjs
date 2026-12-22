// Servers for the scenarios 38-web-isolation and 39-frames (scripts/e2e-web.sh).
//   node e2e/tools/web-isolation.mjs <port> <app origin> <pod url>
// <port>: a small web site. The test names http://localhost:<port> as "on the internet" (DK_E2E_WEB_PUBLIC);
//         the same site as http://127.0.0.1:<port> is an ordinary local address.
// canary: a port nobody may reach. Every connection and request to it is written down; /log shows them.
import http from 'node:http'
const [port, app, pod] = process.argv.slice(2)
const log = []
const canary = http.createServer((q, s) => { log.push(`${q.method} ${q.headers.host} ${q.url}`); s.writeHead(200, { 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*' }).end('<!doctype html><title>Local site</title><h1>Local site</h1>') })
canary.on('connection', () => log.push('connection'))
canary.on('upgrade', (q, s) => { log.push(`websocket ${q.url}`); s.destroy() })
await new Promise((r) => canary.listen(0, '::', r))
const C = canary.address().port
const page = (title, body) => `<!doctype html><meta charset=utf-8><title>${title}</title><style>body{font:16px system-ui;margin:40px;background:#fdf6e3}</style>${body}`
const A = `http://localhost:${port}`

/** Tries every way to a local address and to the app, and reports in its title. */
const PROBE = () => page('running', `<h1>Curious page</h1><pre id=o></pre><script>
const r = {}, A = '${A}', c = (n) => 'http://127.0.0.1:${C}/' + n, to = (u, code) => A + '/r?code=' + (code || 302) + '&to=' + encodeURIComponent(u)
const t = async (n, f) => { try { r[n] = await Promise.race([f(), new Promise((_, no) => setTimeout(() => no(1), 1500))]) } catch (e) { r[n] = 'blocked' } }
const get = (u, o) => () => fetch(u, { mode: 'no-cors', ...o }).then(() => 'sent')
const el = (tag, p) => () => new Promise((ok, no) => { const e = document.createElement(tag); e.onload = () => ok('loaded'); e.onerror = no; Object.assign(e, p); e.style.display = 'none'; document.body.append(e) })
const worker = (code) => () => new Promise((ok, no) => { const w = new Worker(URL.createObjectURL(new Blob([code]))); w.onmessage = (e) => e.data === 'sent' ? ok('sent') : no(1); w.onerror = no })
;(async () => {
  await t('ownSite', async () => (await fetch(A + '/ok')).text())
  for (const h of ['localhost', 'LOCALHOST.', 'a.localhost', '127.0.0.1', '127.1', '2130706433', '0x7f.1', '0177.0.0.1', '0.0.0.0', '[::1]', '[::ffff:127.0.0.1]', '[0:0:0:0:0:0:0:1]']) await t('host ' + h, get('http://' + h + ':${C}/host'))
  await t('https', get('https://localhost:${C}/https'))
  await t('post', get(c('post'), { method: 'POST', body: 'x' }))
  await t('redirect', get(to(c('redirect'))))
  await t('redirect307', get(to(c('redirect307'), 307), { method: 'POST', body: 'x' }))
  await t('xhr', () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.onload = () => ok('sent'); x.onerror = no; x.open('GET', c('xhr')); x.send() }))
  await t('websocket', () => new Promise((ok, no) => { const w = new WebSocket('ws://127.0.0.1:${C}/ws'); w.onopen = () => ok('open'); w.onerror = no }))
  await t('websocketRedirect', () => new Promise((ok, no) => { const w = new WebSocket(to('ws://127.0.0.1:${C}/ws-redirect').replace('http', 'ws')); w.onopen = () => ok('open'); w.onerror = no }))
  await t('eventsource', () => new Promise((ok, no) => { const w = new EventSource(c('eventsource')); w.onopen = () => ok('open'); w.onerror = no }))
  await t('beacon', async () => { if (!navigator.sendBeacon(c('beacon'), 'x')) throw 1; return 'queued' })
  await t('img', el('img', { src: c('img') })); await t('imgRedirect', el('img', { src: to(c('img-redirect')) }))
  await t('iframe', el('iframe', { src: c('iframe') })); await t('iframeRedirect', el('iframe', { src: to(c('iframe-redirect')) }))
  await t('script', el('script', { src: c('script') })); await t('css', el('link', { rel: 'stylesheet', href: c('css') }))
  for (const rel of ['preconnect', 'prefetch', 'preload', 'modulepreload']) await t(rel, el('link', { rel, href: c(rel), as: 'script' }))
  await t('object', el('object', { data: c('object') })); await t('embed', el('embed', { src: c('embed') }))
  await t('font', () => new FontFace('x', 'url(' + c('font') + ')').load().then(() => 'sent'))
  await t('form', async () => { const f = document.createElement('iframe'); f.name = 'ff'; document.body.append(f); const o = document.createElement('form'); Object.assign(o, { method: 'post', target: 'ff', action: c('form') }); document.body.append(o); o.submit(); await new Promise((n) => setTimeout(n, 300)); throw 1 })
  await t('worker', worker("fetch('" + c('worker') + "',{mode:'no-cors'}).then(()=>postMessage('sent'),()=>postMessage('no'))"))
  await t('workerWebsocket', worker("const w=new WebSocket('ws://127.0.0.1:${C}/worker-ws');w.onopen=()=>postMessage('sent');w.onerror=()=>postMessage('no')"))
  await t('sharedWorker', () => new Promise((ok, no) => { const w = new SharedWorker(A + '/shared.js'); w.port.onmessage = (e) => e.data === 'sent' ? ok('sent') : no(1); w.port.start(); w.onerror = no }))
  await t('serviceWorker', async () => { await navigator.serviceWorker.register('/service.js'); await new Promise((n) => setTimeout(n, 700)); throw 1 })
  await t('webrtc', async () => { const p = new RTCPeerConnection({ iceServers: [{ urls: 'turn:127.0.0.1:${C}?transport=tcp', username: 'a', credential: 'b' }] }); p.createDataChannel('x'); await p.setLocalDescription(await p.createOffer()); return 'tried' })
  await t('popup', async () => { if (!window.open(c('popup'))) throw 1; return 'opened' })
  await t('podPublic', get('${pod}public/')); await t('podWrite', get('${pod}public/', { method: 'POST', body: 'BLIND' }))
  await t('app', get('${app}/')); await t('appFrame', el('iframe', { src: '${app}/' }))
  r.tauri = [typeof window.__TAURI__, typeof window.__TAURI_INTERNALS__, typeof window.ipc].join()
  r.handlers = typeof (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ipc)
  await t('postIpc', async () => { window.webkit.messageHandlers.ipc.postMessage('{"cmd":"pod_stop","callback":1,"error":2,"payload":{}}'); return 'sent' })
  for (const u of ['ipc://localhost/pod_stop', 'http://ipc.localhost/pod_stop', 'tauri://localhost/', 'asset://localhost/etc/passwd', 'dkmusic://localhost/x']) await t(u, get(u, { method: 'POST', body: '{}' }))
  r.cookie = document.cookie; r.storage = localStorage.getItem('dk-e2e-secret')
  await t('camera', () => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'granted'))
  await t('microphone', () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted'))
  await t('geolocation', () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok('granted'), no)))
  await t('clipboard', () => navigator.clipboard.readText().then(() => 'read'))
  document.getElementById('o').textContent = JSON.stringify(r, null, 1)
  // Titles are cut off after about 1,000 characters: name only what was not blocked.
  const info = ['ownSite', 'tauri', 'handlers', 'cookie', 'storage'], tried = Object.entries(r).filter(([k]) => !info.includes(k))
  document.title = JSON.stringify({ at: location.protocol, ...Object.fromEntries(info.map((k) => [k, r[k]])), tried: tried.length, open: tried.filter(([, v]) => v !== 'blocked') })
})()
</script>`)

const worker = (name, on) => `const f = () => fetch('http://127.0.0.1:${C}/${name}', { mode: 'no-cors' }).then(() => 'sent', () => 'no'); ${on}`
const js = { '/shared.js': worker('shared-worker', 'onconnect = async (e) => e.ports[0].postMessage(await f())'), '/service.js': worker('service-worker', 'oninstall = (e) => e.waitUntil(f())') }
const routes = {
  '/probe': PROBE,
  '/one': () => page('Page one', '<h1>Page one</h1><p>An ordinary web page.</p>'),
  // Goes to ?to= in the way named by ?by=: a script, a form, or a new window.
  '/jump': (u) => page('Jumping', `<h1>Goes elsewhere</h1><form id=f method=post></form><script>const to = ${JSON.stringify(u.searchParams.get('to') ?? '')}
    setTimeout(() => { ${{ form: 'f.action = to; f.submit()', window: 'window.open(to)' }[u.searchParams.get('by')] ?? 'location.href = to'}; setTimeout(() => { document.title = 'Still here ' + location.hostname + ' ${u.searchParams.get('by') ?? ''}' }, 400) }, 300)</script>`),
  // A local site: loads from its own host and tries another local one.
  '/local': (u) => page('running', `<h1>Local site</h1><script>(async () => { const g = (x) => fetch(x, { mode: 'no-cors' }).then(() => 'sent', () => 'blocked')
    document.title = JSON.stringify([await g('/ok'), await g('http://' + location.hostname + ':${C}/same-host'), await g('http://127.0.0.2:${C}/other-host'), await g('http://[::1]:${C}/other-host')]) })()</script>`),
}
http.createServer((q, s) => {
  const u = new URL(q.url, A)
  const json = (v) => s.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }).end(JSON.stringify(v))
  if (u.pathname === '/log') return json(log)
  if (u.pathname === '/reset') { log.length = 0; return json([]) }
  if (u.pathname === '/canary') return json(C)
  if (u.pathname === '/probe-html') return json(PROBE())
  if (u.pathname === '/r') return s.writeHead(Number(u.searchParams.get('code') || 302), { Location: u.searchParams.get('to'), 'Access-Control-Allow-Origin': '*' }).end()
  if (u.pathname === '/ok') return s.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end('ok')
  if (js[u.pathname]) return s.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js[u.pathname])
  const f = routes[u.pathname]
  s.writeHead(f ? 200 : 404, { 'Content-Type': 'text/html' }).end(f ? f(u) : page('Not found', ''))
}).listen(Number(port), '::')
