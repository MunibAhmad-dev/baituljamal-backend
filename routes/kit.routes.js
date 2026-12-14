const router = require('express').Router()
const ctrl = require('../controllers/kit.controller')

router.get('/',      ctrl.list)   // active kits, for the shop
router.get('/:slug', ctrl.get)

module.exports = router
