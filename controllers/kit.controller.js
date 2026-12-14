// Whole kits: a set of products sold together at one price.
const prisma = require('../config/prisma')
const { ok, created, fail, notFound } = require('../utils/apiResponse')
const { deleteLocalFile } = require('../utils/fileHelper')

const productFields = {
  id: true, name: true, nameUrdu: true, slug: true, image: true, gallery: true,
  price: true, sizes: true, inStock: true, isPublished: true, categorySlug: true,
}

const include = {
  items: { orderBy: { sortOrder: 'asc' }, include: { product: { select: productFields } } },
}

// Adds what the pieces would cost bought one by one, so the shop can show the saving.
function shape(kit) {
  const separatePrice = kit.items.reduce((sum, i) => sum + (i.product?.price || 0) * i.qty, 0)
  const pieces = kit.items.reduce((sum, i) => sum + i.qty, 0)
  return { ...kit, separatePrice, pieces }
}

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 60) || 'kit'

async function uniqueSlug(name, exceptId) {
  const base = slugify(name)
  let slug = base
  for (let n = 2; ; n++) {
    const taken = await prisma.kit.findUnique({ where: { slug } })
    if (!taken || taken.id === exceptId) return slug
    slug = `${base}-${n}`
  }
}

// Reads and checks the kit form. Returns { data, items } or { error }.
async function readBody(body, { partial = false } = {}) {
  const data = {}
  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim()
    if (!name) return { error: 'Give the kit a name' }
    data.name = name.slice(0, 120)
  }
  if (body.nameUrdu    !== undefined) data.nameUrdu    = String(body.nameUrdu || '').trim() || null
  if (body.description !== undefined) data.description = String(body.description || '').trim() || null
  if (!partial || body.price !== undefined) {
    const price = parseInt(body.price, 10)
    if (!(price > 0)) return { error: 'Set a kit price above zero' }
    data.price = price
  }
  if (body.isActive  !== undefined) data.isActive  = body.isActive === true || body.isActive === 'true'
  if (body.featured  !== undefined) data.featured  = body.featured === true || body.featured === 'true'
  if (body.sortOrder !== undefined) data.sortOrder = parseInt(body.sortOrder, 10) || 0

  let items
  if (!partial || body.items !== undefined) {
    if (!Array.isArray(body.items) || body.items.length === 0) return { error: 'Add at least one product to the kit' }
    const ids = [...new Set(body.items.map(i => i.productId).filter(Boolean))]
    const found = await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true } })
    if (found.length !== ids.length) return { error: 'One of the products in the kit no longer exists. Remove it and save again.' }
    items = body.items.map((i, n) => ({
      productId: i.productId,
      qty:       Math.min(99, Math.max(1, parseInt(i.qty, 10) || 1)),
      size:      typeof i.size === 'string' && i.size.trim() ? i.size.trim().slice(0, 60) : null,
      sortOrder: n,
    }))
  }
  return { data, items }
}

// ── Shop ─────────────────────────────────────────────────────────────────────

exports.list = async (req, res) => {
  const kits = await prisma.kit.findMany({
    where:   { isActive: true, items: { some: {} } },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
    include,
  })
  return ok(res, kits.map(shape))
}

exports.get = async (req, res) => {
  const kit = await prisma.kit.findFirst({ where: { slug: req.params.slug, isActive: true }, include })
  if (!kit) return notFound(res, 'Kit not found')
  return ok(res, shape(kit))
}

// ── Admin ────────────────────────────────────────────────────────────────────

exports.adminList = async (req, res) => {
  const kits = await prisma.kit.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }], include })
  return ok(res, kits.map(shape))
}

exports.adminGet = async (req, res) => {
  const kit = await prisma.kit.findUnique({ where: { id: req.params.id }, include })
  if (!kit) return notFound(res, 'Kit not found')
  return ok(res, shape(kit))
}

exports.create = async (req, res) => {
  const { data, items, error } = await readBody(req.body)
  if (error) return fail(res, error, 400)
  const kit = await prisma.kit.create({
    data:    { ...data, slug: await uniqueSlug(data.name), items: { create: items } },
    include,
  })
  return created(res, shape(kit))
}

exports.update = async (req, res) => {
  const existing = await prisma.kit.findUnique({ where: { id: req.params.id } })
  if (!existing) return notFound(res, 'Kit not found')
  const { data, items, error } = await readBody(req.body, { partial: true })
  if (error) return fail(res, error, 400)
  if (data.name && data.name !== existing.name) data.slug = await uniqueSlug(data.name, existing.id)

  const kit = await prisma.$transaction(async (tx) => {
    if (items) {
      await tx.kitItem.deleteMany({ where: { kitId: existing.id } })
      await tx.kitItem.createMany({ data: items.map(i => ({ ...i, kitId: existing.id })) })
    }
    return tx.kit.update({ where: { id: existing.id }, data, include })
  })
  return ok(res, shape(kit))
}

exports.remove = async (req, res) => {
  const kit = await prisma.kit.findUnique({ where: { id: req.params.id } })
  if (!kit) return notFound(res, 'Kit not found')
  await prisma.kit.delete({ where: { id: kit.id } })
  deleteLocalFile(kit.image)
  return ok(res, { deleted: true })
}

exports.uploadImage = async (req, res) => {
  if (!req.file) return fail(res, 'Choose a photo', 400)
  const kit = await prisma.kit.findUnique({ where: { id: req.params.id } })
  if (!kit) return notFound(res, 'Kit not found')
  const updated = await prisma.kit.update({ where: { id: kit.id }, data: { image: `/uploads/${req.file.filename}` }, include })
  deleteLocalFile(kit.image)
  return ok(res, shape(updated))
}

exports.removeImage = async (req, res) => {
  const kit = await prisma.kit.findUnique({ where: { id: req.params.id } })
  if (!kit) return notFound(res, 'Kit not found')
  const updated = await prisma.kit.update({ where: { id: kit.id }, data: { image: null }, include })
  deleteLocalFile(kit.image)
  return ok(res, shape(updated))
}
