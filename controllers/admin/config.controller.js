const prisma = require('../../config/prisma')
const { ok, fail } = require('../../utils/apiResponse')
const { deleteLocalFile } = require('../../utils/fileHelper')

const HEX = /^#[0-9a-f]{6}$/i
const BORDERS = ['indigo', 'madder', 'green', 'gold', 'black']

// The patterned home banner: background colour, rug border, medallion and words.
function cleanHeroStyle(h) {
  if (!h || typeof h !== 'object') return null
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  return {
    field:     HEX.test(h.field) ? h.field : '#8E2B22',
    border:    BORDERS.includes(h.border) ? h.border : h.border === 'none' ? 'none' : 'indigo',
    medallion: h.medallion !== false,
    // Several banners: slide on their own, how long each stays, and whether
    // the patterned banner is shown as the first slide before the photos.
    autoplay:  h.autoplay !== false,
    seconds:   Math.min(15, Math.max(3, parseInt(h.seconds, 10) || 6)),
    rugSlide:  h.rugSlide === true,
    heading:   text(h.heading, 120),
    text:      text(h.text, 300),
  }
}

async function getConfig() {
  return (await prisma.siteConfig.findFirst()) ?? prisma.siteConfig.create({ data: { key: 'main' } })
}

exports.get = async (req, res) => {
  let config = await prisma.siteConfig.findFirst()
  if (!config) {
    config = await prisma.siteConfig.create({ data: { key: 'main' } })
  }
  return ok(res, config)
}

exports.update = async (req, res) => {
  let config = await prisma.siteConfig.findFirst()
  if (!config) config = await prisma.siteConfig.create({ data: { key: 'main' } })

  const d    = req.body
  const data = {}
  if (d.freeThreshold   !== undefined) data.freeThreshold   = parseInt(d.freeThreshold)
  if (d.flatFee         !== undefined) data.flatFee         = parseInt(d.flatFee)
  if (d.estimatedDays   !== undefined) data.estimatedDays   = d.estimatedDays
  if (d.freeAreas       !== undefined) data.freeAreas       = Array.isArray(d.freeAreas) ? d.freeAreas : d.freeAreas.split(',').map(s => s.trim())
  if (d.phone           !== undefined) data.phone           = d.phone
  if (d.whatsapp        !== undefined) data.whatsapp        = d.whatsapp
  if (d.email           !== undefined) data.email           = d.email
  if (d.storeName       !== undefined) data.storeName       = d.storeName
  if (d.storeNameArabic !== undefined) data.storeNameArabic = d.storeNameArabic
  if (d.storeAddress    !== undefined) data.storeAddress    = d.storeAddress
  if (d.storeHours      !== undefined) data.storeHours      = d.storeHours
  if (d.announcement    !== undefined) data.announcement    = d.announcement
  if (d.seoTitle        !== undefined) data.seoTitle        = d.seoTitle
  if (d.seoDescription  !== undefined) data.seoDescription  = d.seoDescription
  if (d.logoShowName    !== undefined) data.logoShowName    = !!d.logoShowName
  if (d.heroStyle       !== undefined) data.heroStyle       = cleanHeroStyle(d.heroStyle) ?? undefined

  const updated = await prisma.siteConfig.update({ where: { id: config.id }, data })
  return ok(res, updated)
}

exports.uploadLogo = async (req, res) => {
  if (!req.file) return fail(res, 'Choose a logo picture', 400)
  const config = await getConfig()
  deleteLocalFile(config.logo)
  const updated = await prisma.siteConfig.update({
    where: { id: config.id },
    data:  { logo: `/uploads/${req.file.filename}` },
  })
  return ok(res, updated)
}

exports.removeLogo = async (req, res) => {
  const config = await getConfig()
  deleteLocalFile(config.logo)
  const updated = await prisma.siteConfig.update({ where: { id: config.id }, data: { logo: null } })
  return ok(res, updated)
}
