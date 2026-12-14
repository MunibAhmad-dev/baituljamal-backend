// Live chat updates, sent with Server-Sent Events: the browser keeps one
// ordinary HTTP request open and the server writes each new message into it.
// Messages themselves are sent with normal POST requests.
//
// Connections are kept in this process's memory, so the API must run as a
// single process (pm2 fork mode, the default). With several processes a
// message would only reach visitors connected to the same one.

const crypto = require('crypto')

const customers = new Map() // conversationId -> Set of open responses
const admins = new Set()

// EventSource cannot send an Authorization header, so the browser first asks
// for a one-time pass with a normal request, then opens the stream with it.
const tickets = new Map() // ticket -> { kind, conversationId?, userId?, expires }
const TICKET_MS = 60 * 1000

function issueTicket(info) {
  const ticket = crypto.randomBytes(24).toString('hex')
  tickets.set(ticket, { ...info, expires: Date.now() + TICKET_MS })
  return ticket
}

function useTicket(ticket) {
  const info = tickets.get(ticket)
  tickets.delete(ticket)
  return info && info.expires > Date.now() ? info : null
}

setInterval(() => {
  const now = Date.now()
  for (const [t, info] of tickets) if (info.expires <= now) tickets.delete(t)
}, 5 * 60 * 1000).unref()

function write(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

// Opens the stream for one browser and keeps it alive until it goes away.
function open(req, res, set) {
  res.writeHead(200, {
    'Content-Type':      'text/event-stream; charset=utf-8',
    'Cache-Control':     'no-cache, no-transform',
    Connection:          'keep-alive',
    'X-Accel-Buffering': 'no', // tells nginx to pass each message straight on
  })
  res.write('retry: 4000\n\n') // reconnect after 4 s if the connection drops
  write(res, 'ready', { at: new Date().toISOString() })
  set.add(res)
  // A comment line every 25 s stops proxies and phone networks closing an idle connection.
  const ping = setInterval(() => res.write(': ping\n\n'), 25 * 1000)
  req.on('close', () => { clearInterval(ping); set.delete(res) })
}

function openCustomer(req, res, conversationId) {
  if (!customers.has(conversationId)) customers.set(conversationId, new Set())
  const set = customers.get(conversationId)
  open(req, res, set)
  req.on('close', () => { if (set.size === 0) customers.delete(conversationId) })
}

const openAdmin = (req, res) => open(req, res, admins)

function toCustomer(conversationId, event, data) {
  for (const res of customers.get(conversationId) || []) write(res, event, data)
}

function toAdmins(event, data) {
  for (const res of admins) write(res, event, data)
}

module.exports = { issueTicket, useTicket, openCustomer, openAdmin, toCustomer, toAdmins }
