const router = require('express').Router()
const ctrl = require('../controllers/auth.controller')
const asyncHandler = require('../utils/asyncHandler')
const { protect } = require('../middleware/auth')

router.post('/register',         asyncHandler(ctrl.register))
router.post('/login',            asyncHandler(ctrl.login))
router.post('/google',           asyncHandler(ctrl.googleLogin))
router.post('/refresh',          asyncHandler(ctrl.refresh))
router.get( '/me',    protect,   asyncHandler(ctrl.getMe))
router.put( '/me',    protect,   asyncHandler(ctrl.updateMe))
router.put( '/phone', protect,   asyncHandler(ctrl.setPhone))
router.post('/logout', protect,  asyncHandler(ctrl.logout))
router.post('/change-password', protect, asyncHandler(ctrl.changePassword))

module.exports = router
