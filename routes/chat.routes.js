const router = require('express').Router()
const rateLimit = require('express-rate-limit')
const { optionalAuth } = require('../middleware/auth')
const chat = require('../controllers/chat.controller')

// Chat has its own limits (it is mounted before the shop-wide limiter):
// a chatting visitor makes many small requests.
const general = rateLimit({ windowMs: 5 * 60 * 1000, max: 150, standardHeaders: true, legacyHeaders: false })
const sending = rateLimit({
  windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'You are sending messages very fast. Wait a moment and try again.' },
})

router.get   ('/stream',   general, chat.stream)            // live updates (visitors and staff)
router.get   ('/',         general, optionalAuth, chat.mine)
router.post  ('/messages', sending, optionalAuth, chat.send)
router.patch ('/details',  general, chat.details)
router.post  ('/read',     general, chat.markRead)
router.post  ('/ticket',   general, chat.customerTicket)

module.exports = router
