require('dotenv').config()
const express   = require('express')
require('./utils/catchAsyncErrors')
const cors      = require('cors')
const morgan    = require('morgan')
const path      = require('path')
const rateLimit = require('express-rate-limit')

const app = express()
app.set('trust proxy', 1) // trust Cloudflare / reverse proxy

// ── Middleware ────────────────────────────────────────────────────────────────
// CLIENT_URL may hold several origins separated by commas.
const allowedOrigins = new Set(
  [
    ...(process.env.CLIENT_URL || '').split(','),
    'https://baituljamal.com',
    'https://www.baituljamal.com',
    'http://localhost:5173',
  ]
    .map(o => o.trim().replace(/\/$/, ''))
    .filter(Boolean)
)
const corsOptions = {
  // Requests without an Origin header (curl, server-to-server, health checks) are allowed.
  origin: (origin, cb) => cb(null, !origin || allowedOrigins.has(origin)),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Chat-Token'],
  maxAge: 86400,
}
app.use(cors(corsOptions))
app.options('*', cors(corsOptions))
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true }))
if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'))

// Serve uploaded images. Upload names are never reused, so browsers may keep them.
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { maxAge: '30d' }))

// Smaller versions of uploaded photos for product lists (before the rate limiter:
// one shop page loads many photos)
app.get('/img/:width/:file', require('./utils/thumbnails').thumbnail)

// Chat with the shop (its own rate limits; the live stream stays open for a long time)
app.use('/api/chat', require('./routes/chat.routes'))

// Global rate limiter — 200 req / 15 min per IP
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 200, standardHeaders: true, legacyHeaders: false }))

// Stricter limiter for auth routes
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 })

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/auth',       authLimiter, require('./routes/auth.routes'))
app.use('/api/products',               require('./routes/product.routes'))
app.use('/api/categories',             require('./routes/category.routes'))
app.use('/api/kits',                   require('./routes/kit.routes'))
app.use('/api/orders',                 require('./routes/order.routes'))
app.use('/api/admin',                  require('./routes/admin.routes'))

// Public config (frontend reads store settings without auth)
app.get('/api/config',          require('./controllers/admin/config.controller').get)

// Public banners (home page carousel)
app.get('/api/banners',         require('./controllers/admin/banners.controller').list)

// One-time make-admin bootstrap (uses env key)
app.post('/api/auth/make-admin', require('./controllers/admin/users.controller').makeAdmin)

// ── Health ────────────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({ status: 'ok', env: process.env.NODE_ENV }))

// ── 404 ──────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` }))

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error(err)
  // Upload too large (multer)
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, message: 'Each photo must be smaller than 8 MB.' })
  }
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({ success: false, message: 'Too many photos in one go. Add up to 12 at a time.' })
  }
  // Prisma unique constraint
  if (err.code === 'P2002') {
    const field = err.meta?.target?.[0] ?? 'field'
    const names = { sku: 'product code', slug: 'web address', phone: 'phone number', email: 'email' }
    return res.status(409).json({ success: false, message: `Another record already uses this ${names[field] || field}. Choose a different one.` })
  }
  // Prisma record not found
  if (err.code === 'P2025') {
    return res.status(404).json({ success: false, message: 'Record not found' })
  }
  const status = err.status || err.statusCode || 500
  res.status(status).json({ success: false, message: err.message || 'Internal server error' })
})

// Last line of defence: log a stray failed promise instead of stopping the shop.
process.on('unhandledRejection', err => console.error('Unhandled rejection:', err))

const PORT = process.env.PORT || 5000
app.listen(PORT, () => console.log(`Server running on port ${PORT} [${process.env.NODE_ENV || 'development'}]`))
