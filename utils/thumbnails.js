// Small versions of uploaded photos, so product lists load quickly on slow
// phone connections. GET /img/600/<file> returns <file> at most 600px wide as
// WebP. Each size is made once, saved in uploads/.thumbs, and served from there
// afterwards. If anything goes wrong the original photo is sent instead.
const fs   = require('fs')
const path = require('path')
const { UPLOAD_DIR } = require('./fileHelper')

let sharp = null
try { sharp = require('sharp') } catch { console.warn('sharp is not installed: /img serves original photos') }

const WIDTHS    = [200, 600, 1200]
const CACHE_DIR = path.join(UPLOAD_DIR, '.thumbs')
const making    = new Map() // one resize per file at a time, however many visitors ask

const cachedName = (width, file) => path.join(CACHE_DIR, `${width}-${file}.webp`)

async function makeThumbnail(source, out, width) {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const tmp = `${out}.${process.pid}.tmp`
  await sharp(source)
    .rotate() // respect the phone's orientation
    .resize({ width, height: Math.round(width * 1.25), fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 })
    .toFile(tmp)
  fs.renameSync(tmp, out)
}

async function thumbnail(req, res) {
  const width = parseInt(req.params.width, 10)
  const file  = req.params.file
  if (!WIDTHS.includes(width) || file.startsWith('.') || !/^[\w.-]+\.(jpe?g|png|webp)$/i.test(file)) {
    return res.status(404).end()
  }
  const source = path.join(UPLOAD_DIR, file)
  if (!fs.existsSync(source)) return res.status(404).end()

  const sendOriginal = () => {
    res.set('Cache-Control', 'public, max-age=3600')
    return res.sendFile(source)
  }
  if (!sharp) return sendOriginal()

  const out = cachedName(width, file)
  try {
    if (!fs.existsSync(out)) {
      if (!making.has(out)) {
        making.set(out, makeThumbnail(source, out, width).finally(() => making.delete(out)))
      }
      await making.get(out)
    }
    // Upload names are never reused, so a size never changes once made.
    res.set('Cache-Control', 'public, max-age=31536000, immutable')
    res.type('image/webp')
    return res.sendFile(out)
  } catch (err) {
    console.error(`Could not make a ${width}px version of ${file}:`, err.message)
    return sendOriginal()
  }
}

// Called when an upload is deleted, so its small versions go too.
function deleteThumbnails(file) {
  for (const width of WIDTHS) {
    try { fs.unlinkSync(cachedName(width, file)) } catch { /* never made */ }
  }
}

module.exports = { thumbnail, deleteThumbnails }
