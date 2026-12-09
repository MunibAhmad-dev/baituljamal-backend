// Express 4 does not catch errors thrown inside async route handlers: a failed
// database call would crash the whole server. This sends those errors to the
// error handler in server.js instead, for every route. Load it before the routes.
const Layer = require('express/lib/router/layer')

Layer.prototype.handle_request = function handle(req, res, next) {
  const fn = this.handle
  if (fn.length > 3) return next() // error handlers are called elsewhere
  try {
    const result = fn(req, res, next)
    if (result && typeof result.catch === 'function') result.catch(next)
  } catch (err) {
    next(err)
  }
}
