// Chat between shop visitors and the shop.
// Visitors are known by a secret token kept in their browser (header X-Chat-Token),
// so they can chat without an account or an email address.
const crypto = require('crypto')
const prisma = require('../config/prisma')
const hub = require('../utils/chatHub')
const { ok, created, fail, notFound } = require('../utils/apiResponse')

const MAX_BODY = 1000
const productFields = { id: true, name: true, image: true, price: true, inStock: true, isPublished: true }

// ── Shapes sent to browsers ─────────────────────────────────────────────────

const forCustomer = (c) => ({
  id: c.id, status: c.status, name: c.name, phone: c.phone,
  unread: c.unreadByCustomer, shopReadAt: c.shopReadAt, createdAt: c.createdAt,
})

const forShop = (c) => ({
  id: c.id, status: c.status, name: c.name, phone: c.phone, userId: c.userId,
  productId: c.productId, unread: c.unreadByShop, customerReadAt: c.customerReadAt,
  lastMessage: c.lastMessage, lastMessageAt: c.lastMessageAt, createdAt: c.createdAt,
})

// Adds the product card to messages that show a product.
async function withProducts(messages) {
  const ids = [...new Set(messages.map(m => m.productId).filter(Boolean))]
  if (!ids.length) return messages.map(m => ({ ...m, product: null }))
  const products = await prisma.product.findMany({ where: { id: { in: ids } }, select: productFields })
  const byId = Object.fromEntries(products.map(p => [p.id, p]))
  return messages.map(m => ({ ...m, product: byId[m.productId] || null }))
}

async function readMessage(body) {
  const text = String(body.body || '').trim()
  if (!text) return { error: 'Write a message first' }
  if (text.length > MAX_BODY) return { error: `Keep messages under ${MAX_BODY} characters` }
  let productId = null
  if (body.productId) {
    const p = await prisma.product.findUnique({ where: { id: String(body.productId) }, select: { id: true } })
    productId = p?.id || null
  }
  return { text, productId }
}

const preview = (text, productId) => (text || (productId ? 'Shared a product' : '')).slice(0, 140)

// ── Visitors ─────────────────────────────────────────────────────────────────

async function findByToken(req) {
  const token = req.get('x-chat-token')
  if (!token || token.length > 100) return null
  return prisma.conversation.findUnique({ where: { token } })
}

// At most 5 new conversations an hour from one connection, to keep out junk.
const started = new Map()
function mayStart(ip) {
  const hour = Date.now() - 60 * 60 * 1000
  const times = (started.get(ip) || []).filter(t => t > hour)
  if (times.length >= 5) return false
  times.push(Date.now())
  started.set(ip, times)
  return true
}
setInterval(() => {
  const hour = Date.now() - 60 * 60 * 1000
  for (const [ip, times] of started) if (!times.some(t => t > hour)) started.delete(ip)
}, 15 * 60 * 1000).unref()

exports.mine = async (req, res) => {
  const convo = await findByToken(req)
  if (!convo) return ok(res, null)
  const messages = await prisma.chatMessage.findMany({
    where: { conversationId: convo.id }, orderBy: { createdAt: 'desc' }, take: 200,
  })
  return ok(res, { conversation: forCustomer(convo), messages: await withProducts(messages.reverse()) })
}

exports.send = async (req, res) => {
  const { text, productId, error } = await readMessage(req.body)
  if (error) return fail(res, error, 400)

  let convo = await findByToken(req)
  let token = null
  if (!convo) {
    if (!mayStart(req.ip)) return fail(res, 'Too many new chats from this connection. Please try again later, or message us on WhatsApp.', 429)
    token = crypto.randomBytes(24).toString('hex')
    convo = await prisma.conversation.create({
      data: {
        token,
        userId:    req.user?.id ?? null,
        name:      req.user?.name ?? null,
        phone:     req.user?.phone ?? null,
        productId,
      },
    })
  }

  const now = new Date()
  const [message, updated] = await prisma.$transaction([
    prisma.chatMessage.create({ data: { conversationId: convo.id, fromShop: false, body: text, productId } }),
    prisma.conversation.update({
      where: { id: convo.id },
      data: {
        status: 'open',
        lastMessage: preview(text, productId),
        lastMessageAt: now,
        unreadByShop: { increment: 1 },
        customerReadAt: now,
        // A visitor who signs in later is linked to their account.
        ...(req.user && !convo.userId ? {
          userId: req.user.id, name: convo.name || req.user.name, phone: convo.phone || req.user.phone,
        } : {}),
      },
    }),
  ])
  const [full] = await withProducts([message])

  hub.toAdmins('message', { conversation: forShop(updated), message: full })
  hub.toCustomer(convo.id, 'message', { message: full }) // the visitor's other open tabs
  return (token ? created : ok)(res, { ...(token ? { token } : {}), conversation: forCustomer(updated), message: full })
}

exports.details = async (req, res) => {
  const convo = await findByToken(req)
  if (!convo) return notFound(res, 'Chat not found')
  const data = {}
  if (req.body.name !== undefined) data.name = String(req.body.name || '').trim().slice(0, 60) || null
  if (req.body.phone !== undefined) {
    const digits = String(req.body.phone || '').replace(/[^\d+]/g, '')
    if (digits && !/^(\+?92|0)?3\d{9}$/.test(digits)) return fail(res, 'Enter a mobile number like 0300 1234567', 400)
    data.phone = digits || null
  }
  const updated = await prisma.conversation.update({ where: { id: convo.id }, data })
  hub.toAdmins('conversation', { conversation: forShop(updated) })
  return ok(res, forCustomer(updated))
}

exports.markRead = async (req, res) => {
  const convo = await findByToken(req)
  if (!convo) return notFound(res, 'Chat not found')
  const updated = await prisma.conversation.update({
    where: { id: convo.id }, data: { unreadByCustomer: 0, customerReadAt: new Date() },
  })
  hub.toAdmins('read', { conversationId: convo.id, by: 'customer', at: updated.customerReadAt })
  return ok(res, forCustomer(updated))
}

exports.customerTicket = async (req, res) => {
  const convo = await findByToken(req)
  if (!convo) return notFound(res, 'Chat not found')
  return ok(res, { ticket: hub.issueTicket({ kind: 'customer', conversationId: convo.id }) })
}

// One stream URL for visitors and staff: the one-time pass says which it is.
exports.stream = async (req, res) => {
  const info = hub.useTicket(String(req.query.ticket || ''))
  if (!info) return res.status(401).json({ success: false, message: 'Pass expired. Ask for a new one.' })
  if (info.kind === 'admin') return hub.openAdmin(req, res)
  return hub.openCustomer(req, res, info.conversationId)
}

// ── Staff ────────────────────────────────────────────────────────────────────

exports.adminTicket = async (req, res) => ok(res, { ticket: hub.issueTicket({ kind: 'admin', userId: req.user.id }) })

exports.adminList = async (req, res) => {
  const status = ['open', 'closed'].includes(req.query.status) ? req.query.status : undefined
  const q = String(req.query.q || '').trim()
  const where = {
    ...(status ? { status } : {}),
    ...(q ? { OR: [
      { name:  { contains: q, mode: 'insensitive' } },
      { phone: { contains: q.replace(/\s/g, '') } },
      { lastMessage: { contains: q, mode: 'insensitive' } },
    ] } : {}),
  }
  const [conversations, unread] = await Promise.all([
    prisma.conversation.findMany({ where, orderBy: { lastMessageAt: 'desc' }, take: 100 }),
    prisma.conversation.aggregate({ _sum: { unreadByShop: true } }),
  ])
  return ok(res, { conversations: conversations.map(forShop), unread: unread._sum.unreadByShop ?? 0 })
}

exports.adminUnread = async (req, res) => {
  const unread = await prisma.conversation.aggregate({ _sum: { unreadByShop: true } })
  return ok(res, { unread: unread._sum.unreadByShop ?? 0 })
}

exports.adminGet = async (req, res) => {
  const convo = await prisma.conversation.findUnique({ where: { id: req.params.id } })
  if (!convo) return notFound(res, 'Chat not found')
  const now = new Date()
  const updated = await prisma.conversation.update({ where: { id: convo.id }, data: { unreadByShop: 0, shopReadAt: now } })
  if (convo.unreadByShop > 0) {
    hub.toCustomer(convo.id, 'read', { by: 'shop', at: now })
    hub.toAdmins('read', { conversationId: convo.id, by: 'shop', at: now })
  }
  const [messages, startProduct, user] = await Promise.all([
    prisma.chatMessage.findMany({ where: { conversationId: convo.id }, orderBy: { createdAt: 'asc' }, take: 500 }),
    convo.productId ? prisma.product.findUnique({ where: { id: convo.productId }, select: productFields }) : null,
    convo.userId ? prisma.user.findUnique({ where: { id: convo.userId }, select: { id: true, name: true, phone: true, email: true } }) : null,
  ])
  return ok(res, { conversation: forShop(updated), messages: await withProducts(messages), product: startProduct, user })
}

// The conversation is open on a staff screen when a new message arrives.
exports.adminRead = async (req, res) => {
  const convo = await prisma.conversation.findUnique({ where: { id: req.params.id } })
  if (!convo) return notFound(res, 'Chat not found')
  const now = new Date()
  const updated = await prisma.conversation.update({ where: { id: convo.id }, data: { unreadByShop: 0, shopReadAt: now } })
  hub.toCustomer(convo.id, 'read', { by: 'shop', at: now })
  hub.toAdmins('read', { conversationId: convo.id, by: 'shop', at: now })
  return ok(res, forShop(updated))
}

exports.adminSend = async (req, res) => {
  const convo = await prisma.conversation.findUnique({ where: { id: req.params.id } })
  if (!convo) return notFound(res, 'Chat not found')
  const { text, productId, error } = await readMessage(req.body)
  if (error) return fail(res, error, 400)
  const now = new Date()
  const [message, updated] = await prisma.$transaction([
    prisma.chatMessage.create({ data: { conversationId: convo.id, fromShop: true, body: text, productId } }),
    prisma.conversation.update({
      where: { id: convo.id },
      data: {
        lastMessage: preview(text, productId), lastMessageAt: now,
        unreadByCustomer: { increment: 1 }, unreadByShop: 0, shopReadAt: now,
      },
    }),
  ])
  const [full] = await withProducts([message])
  hub.toCustomer(convo.id, 'message', { message: full, conversation: forCustomer(updated) })
  hub.toAdmins('message', { conversation: forShop(updated), message: full })
  return created(res, { conversation: forShop(updated), message: full })
}

exports.adminUpdate = async (req, res) => {
  const convo = await prisma.conversation.findUnique({ where: { id: req.params.id } })
  if (!convo) return notFound(res, 'Chat not found')
  const data = {}
  if (['open', 'closed'].includes(req.body.status)) data.status = req.body.status
  if (req.body.name !== undefined) data.name = String(req.body.name || '').trim().slice(0, 60) || null
  if (req.body.phone !== undefined) data.phone = String(req.body.phone || '').replace(/[^\d+]/g, '') || null
  const updated = await prisma.conversation.update({ where: { id: convo.id }, data })
  hub.toAdmins('conversation', { conversation: forShop(updated) })
  hub.toCustomer(convo.id, 'conversation', { conversation: forCustomer(updated) })
  return ok(res, forShop(updated))
}

exports.adminRemove = async (req, res) => {
  const convo = await prisma.conversation.findUnique({ where: { id: req.params.id } })
  if (!convo) return notFound(res, 'Chat not found')
  await prisma.conversation.delete({ where: { id: convo.id } })
  hub.toAdmins('deleted', { conversationId: convo.id })
  hub.toCustomer(convo.id, 'deleted', {})
  return ok(res, { deleted: true })
}
