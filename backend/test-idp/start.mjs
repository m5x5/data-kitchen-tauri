// Starts the Community Solid Server CLI listening on 127.0.0.1 only (CSS 7 has no host option and would
// otherwise listen on every interface). It listens on
// net.Server so it also covers the HTTPS server.
import net from 'node:net'
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (port, ...rest) {
  return typeof port === 'number' ? listen.call(this, port, '127.0.0.1', ...rest) : listen.call(this, port, ...rest)
}
await import('@solid/community-server/bin/server.js')
