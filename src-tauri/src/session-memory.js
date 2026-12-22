  // Only what SolidOS uses of IndexedDB, for the one database that holds a login (platform.rs).
  // On the prototype: WebKit may drop the `indexedDB` object with everything set on it, and make a new one.
  var NAME = 'soidc', stores = new Map(), P = IDBFactory.prototype, open = P.open, remove = P.deleteDatabase
  // A login of an earlier start is gone: do not wait for it.
  try {
    if (!sessionStorage.getItem('dk.started')) { sessionStorage.setItem('dk.started', '1'); localStorage.removeItem('dk.hadSession') }
  } catch (e) { /* no storage */ }
  remove.call(indexedDB, NAME)
  function target(o) {
    var t = new EventTarget()
    o.addEventListener = t.addEventListener.bind(t)
    o.removeEventListener = t.removeEventListener.bind(t)
    o.fire = function (type) {
      var e = new Event(type)
      Object.defineProperty(e, 'target', { value: o })
      if (typeof o['on' + type] === 'function') o['on' + type](e)
      t.dispatchEvent(e)
    }
    return o
  }
  function transaction(name) {
    var open = 0, tx = target({ error: null, abort: function () {} })
    function request(work) {
      var r = target({ result: undefined, error: null, transaction: tx })
      open++
      setTimeout(function () {
        r.result = work()
        r.fire('success')
        if (--open === 0) setTimeout(function () { if (open === 0) tx.fire('complete') }, 0)
      }, 0)
      return r
    }
    tx.objectStore = function (s) {
      var m = stores.get(s || name)
      if (!m) throw new DOMException('no such store', 'NotFoundError')
      return {
        get: function (k) { return request(function () { return m.get(k) }) },
        put: function (v, k) { return request(function () { m.set(k, v); return k }) },
        delete: function (k) { return request(function () { m.delete(k) }) },
        clear: function () { return request(function () { m.clear() }) },
      }
    }
    return tx
  }
  function database() {
    return target({
      name: NAME, version: 1,
      objectStoreNames: { contains: function (s) { return stores.has(s) } },
      createObjectStore: function (s) { stores.set(s, new Map()); return {} },
      transaction: function (names) { return transaction([].concat(names)[0]) },
      close: function () {},
    })
  }
  Object.defineProperty(P, 'open', { configurable: true, writable: true, value: function (name, version) {
    if (String(name) !== NAME) return arguments.length > 1 ? open.call(this, name, version) : open.call(this, name)
    var r = target({ result: database(), error: null })
    setTimeout(function () { if (!stores.size) r.fire('upgradeneeded'); r.fire('success') }, 0)
    return r
  } })
  Object.defineProperty(P, 'deleteDatabase', { configurable: true, writable: true, value: function (name) {
    if (String(name) === NAME) stores.clear()
    return remove.call(this, name)
  } })
  // The login library renews tokens in a SharedWorker, which reads and writes the database by itself, on disk.
  // Its code runs in the page instead, where it finds the login in memory. It is the only shared worker here.
  window.SharedWorker = function (url) {
    var channel = new MessageChannel()
    this.port = channel.port1
    import(new URL(url, location.href).href).then(function () {
      var connect = self.onconnect
      self.onconnect = null
      connect({ ports: [channel.port2] })
    }).catch(function (e) { console.error('The login cannot be renewed:', e) })
  }
