  // Only what SolidOS uses of IndexedDB, for the one database that holds a login (platform.rs).
  var NAME = 'soidc', stores = new Map(), real = indexedDB, open = real.open.bind(real), remove = real.deleteDatabase.bind(real)
  // A login of an earlier start is gone: do not wait for it.
  try {
    if (!sessionStorage.getItem('dk.started')) { sessionStorage.setItem('dk.started', '1'); localStorage.removeItem('dk.hadSession') }
  } catch (e) { /* no storage */ }
  remove(NAME)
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
  Object.defineProperty(real, 'open', { configurable: true, writable: true, value: function (name, version) {
    if (name !== NAME) return arguments.length > 1 ? open(name, version) : open(name)
    var r = target({ result: database(), error: null })
    setTimeout(function () { if (!stores.size) r.fire('upgradeneeded'); r.fire('success') }, 0)
    return r
  } })
  Object.defineProperty(real, 'deleteDatabase', { configurable: true, writable: true, value: function (name) {
    if (name === NAME) stores.clear()
    return remove(name)
  } })
