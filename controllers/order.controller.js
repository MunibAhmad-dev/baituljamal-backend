const prisma          = require('../config/prisma')
const { Prisma }      = require('@prisma/client')
const generateOrderId = require('../utils/generateOrderId')
const { ok, created, fail, notFound } = require('../utils/apiResponse')

// Kit lines get their price, name and contents from the shop's own records,
// never from the browser. Returns the items ready to save, or { error }.
async function resolveKits(items) {
  const kitIds = [...new Set(items.map(i => i.kitId).filter(Boolean))]
  if (!kitIds.length) return { items }
  const kits = await prisma.kit.findMany({
    where:   { id: { in: kitIds }, isActive: true },
    include: { items: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { name: true } } } } },
  })
  const byId = Object.fromEntries(kits.map(k => [k.id, k]))
  const out = []
  for (const i of items) {
    if (!i.kitId) { out.push(i); continue }
    const kit = byId[i.kitId]
    if (!kit) return { error: 'A kit in your cart is no longer available. Remove it and try again.' }
    out.push({
      ...i,
      productId:   null,
      name:        kit.name,
      nameUrdu:    kit.nameUrdu,
      unitPrice:   kit.price,
      size:        null,
      catalogItem: null,
      kitId:       kit.id,
      kitContents: kit.items.map(k => ({ name: k.product.name, qty: k.qty, size: k.size })),
    })
  }
  return { items: out }
}

exports.placeOrder = async (req, res) => {
  const { customer, payment } = req.body
  let { items } = req.body
  if (!customer?.name || !customer?.phone || !customer?.address)
    return fail(res, 'customer name, phone and address are required', 400)
  if (!items?.length) return fail(res, 'Order must have at least one item', 400)
  // Signed-in customers are not asked for an email: their account's is used.
  const typed = typeof customer.email === 'string' ? customer.email.trim().toLowerCase() : ''
  const email = typed || req.user?.email || ''
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 'Enter a valid email address', 400)

  const resolved = await resolveKits(items)
  if (resolved.error) return fail(res, resolved.error, 400)
  items = resolved.items

  const config = await prisma.siteConfig
    .findFirst({ select: { freeThreshold: true, flatFee: true } })
    .catch(() => null) ?? { freeThreshold: 5000, flatFee: 300 }
  const subtotal = items.reduce((s, i) => s + i.unitPrice * i.qty, 0)

  // Check if any item belongs to a kit category → free delivery
  let isKitOrder = items.some(i => i.kitId)
  const productIds = items.map(i => i.productId).filter(Boolean)
  if (!isKitOrder && productIds.length > 0) {
    try {
      const prods = await prisma.product.findMany({
        where:  { id: { in: productIds } },
        select: { categorySlug: true },
      })
      const catSlugs = [...new Set(prods.map(p => p.categorySlug).filter(Boolean))]
      if (catSlugs.length > 0) {
        const kitCount = await prisma.category.count({ where: { slug: { in: catSlugs }, isKit: true } })
        isKitOrder = kitCount > 0
      }
    } catch { /* isKit migration pending — skip, apply normal delivery */ }
  }

  const deliveryFee = isKitOrder || subtotal >= config.freeThreshold ? 0 : config.flatFee
  const grandTotal  = subtotal + deliveryFee
  const orderId     = await generateOrderId()

  const phone = customer.phone.replace(/\D/g, '').replace(/^92/, '0')

  const data = {
    orderId,
    userId:        req.user?.id ?? null,
    customerName:  customer.name,
    customerPhone: phone,
    customerEmail: email || null,
    customerCity:  customer.city  ?? null,
    customerAddr:  customer.address,
    customerNotes: customer.notes ?? null,
    subtotal,
    deliveryFee,
    grandTotal,
    payment: payment === 'bank' ? 'bank' : 'cod',
    items: {
      create: items.map(i => ({
        productId:   i.productId   ?? null,
        name:        i.name,
        nameUrdu:    i.nameUrdu    ?? null,
        image:       i.image       ?? null,
        size:        i.size        ?? null,
        qty:         i.qty,
        unitPrice:   i.unitPrice,
        totalPrice:  i.unitPrice * i.qty,
        catalogItem: i.catalogItem ?? null,
        ...(i.kitId ? { kitId: i.kitId, kitContents: i.kitContents } : {}),
      }))
    },
    statusHistory: { create: [{ status: 'placed', note: 'Order placed' }] }
  }
  const include = { items: true, statusHistory: true }

  let order
  try {
    order = await prisma.order.create({ data, include })
  } catch (err) {
    // The email column arrives with `npx prisma db push`. Until that has run on the
    // server, keep taking orders and put the email in the notes instead.
    const missingEmailColumn = /customerEmail/.test(String(err?.message)) || err?.code === 'P2022'
    if (!missingEmailColumn) throw err
    const { customerEmail, ...rest } = data
    if (customerEmail) rest.customerNotes = [rest.customerNotes, `Email: ${customerEmail}`].filter(Boolean).join(' | ')
    // Ask only for the columns the database already has.
    const select = { items: true, statusHistory: true }
    for (const field of Object.keys(Prisma.OrderScalarFieldEnum)) if (field !== 'customerEmail') select[field] = true
    order = await prisma.order.create({ data: rest, select })
  }

  return created(res, order)
}

exports.getByOrderId = async (req, res) => {
  const order = await prisma.order.findFirst({
    where:   { orderId: { equals: req.params.orderId.toUpperCase() } },
    include: { items: true, statusHistory: { orderBy: { at: 'asc' } } }
  })
  if (!order) return notFound(res, 'Order not found')
  return ok(res, order)
}

exports.getByPhone = async (req, res) => {
  const phone = req.params.phone.replace(/\D/g, '').replace(/^92/, '0')
  const orders = await prisma.order.findMany({
    where:   { customerPhone: phone },
    include: { items: true, statusHistory: { orderBy: { at: 'asc' } } },
    orderBy: { createdAt: 'desc' }
  })
  return ok(res, orders)
}

exports.getMyOrders = async (req, res) => {
  const orders = await prisma.order.findMany({
    where:   { userId: req.user.id },
    include: { items: true, statusHistory: { orderBy: { at: 'asc' } } },
    orderBy: { createdAt: 'desc' }
  })
  return ok(res, orders)
}
