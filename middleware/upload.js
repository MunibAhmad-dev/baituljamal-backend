const multer = require('multer')
const path   = require('path')
const fs     = require('fs')
const { UPLOAD_DIR } = require('../utils/fileHelper')

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true })
    cb(null, UPLOAD_DIR)
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase()
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`)
  }
})

const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.webp']
    if (allowed.includes(path.extname(file.originalname).toLowerCase())) return cb(null, true)
    const err = new Error(`"${file.originalname}" is not a JPG, PNG or WebP photo. iPhone HEIC photos must be converted first.`)
    err.status = 400
    cb(err)
  }
})

module.exports = upload
