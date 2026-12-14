// Expenses, and the shop's earnings: money received from delivered orders,
// minus what was spent. Months follow Pakistan time (UTC+5).
const prisma = require('../../config/prisma')
const { ok, created, fail, notFound } = require('../../utils/apiResponse')

const CATEGORIES = ['stock', 'rent', 'salaries', 'bills', 'delivery', 'shop', 'ads', 'other']
const PKT = 5 * 60 * 60 * 1000

// 'YYYY-MM' → the first moment of that month, Pakistan time
const monthStart = (y, m) => new Date(Date.UTC(y, m, 1) - PKT)
const dayKey = (date) => new Date(date.getTime() + PKT).toISOString().slice(0, 10)

function parseMonth(s) {
  const m = /^(\d{4})-(\d{2})$/.exec(s || '')
  if (m) return { y: +m[1], m: +m[2] - 1 }
  const now = new Date(Date.now() + PKT)
  return { y: now.getUTCFullYear(), m: now.getUTCMonth() }
}

function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '')
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - PKT)
  return isNaN(d) ? null : d
}

const shapeExpense = (e) => ({ ...e, day: dayKey(e.date) })

function readExpense(body) {
  const date = parseDay(body.day)
  if (!date) return { error: 'Choose the date of the expense' }
  if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) return { error: 'The date cannot be in the future' }
  const amount = parseInt(body.amount, 10)
  if (!(amount > 0)) return { error: 'Enter the amount spent' }
  if (amount > 100000000) return { error: 'That amount is too large. Check the number.' }
  if (!CATEGORIES.includes(body.category)) return { error: 'Choose what the money was spent on' }
  const note = String(body.note || '').trim().slice(0, 200) || null
  return { data: { date, amount, category: body.category, note } }
}

// ── Expenses ─────────────────────────────────────────────────────────────────

exports.listExpenses = async (req, res) => {
  const { y, m } = parseMonth(req.query.month)
  const expenses = await prisma.expense.findMany({
    where:   { date: { gte: monthStart(y, m), lt: monthStart(y, m + 1) } },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  })
  return ok(res, expenses.map(shapeExpense))
}

exports.createExpense = async (req, res) => {
  const { data, error } = readExpense(req.body)
  if (error) return fail(res, error, 400)
  return created(res, shapeExpense(await prisma.expense.create({ data })))
}

exports.updateExpense = async (req, res) => {
  const found = await prisma.expense.findUnique({ where: { id: req.params.id } })
  if (!found) return notFound(res, 'Expense not found')
  const { data, error } = readExpense(req.body)
  if (error) return fail(res, error, 400)
  return ok(res, shapeExpense(await prisma.expense.update({ where: { id: found.id }, data })))
}

exports.deleteExpense = async (req, res) => {
  const found = await prisma.expense.findUnique({ where: { id: req.params.id } })
  if (!found) return notFound(res, 'Expense not found')
  await prisma.expense.delete({ where: { id: found.id } })
  return ok(res, { deleted: true })
}

// ── Earnings ─────────────────────────────────────────────────────────────────
// Sales count an order when it is delivered (cash on delivery is paid then),
// in the week, month or year it was delivered. Cancelled and returned orders
// never count. Weeks start on Monday.
//
// Dates below are "Pakistan wall-clock" times: real time + 5 hours, read as UTC.

const DAY = 24 * 60 * 60 * 1000
const HISTORY = { week: 8, month: 6, year: 4 }

function periodStart(period, wall) {
  const d = new Date(wall)
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate()
  if (period === 'year')  return Date.UTC(y, 0, 1)
  if (period === 'month') return Date.UTC(y, m, 1)
  return Date.UTC(y, m, day - ((d.getUTCDay() + 6) % 7))
}
function addPeriods(period, wall, n) {
  const d = new Date(wall)
  if (period === 'year')  return Date.UTC(d.getUTCFullYear() + n, 0, 1)
  if (period === 'month') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)
  return wall + n * 7 * DAY
}
const wallDay = (wall) => new Date(wall).toISOString().slice(0, 10)

exports.summary = async (req, res) => {
  const period = HISTORY[req.query.period] ? req.query.period : 'month'
  const today = Date.now() + PKT
  const asked = parseDay(req.query.at)
  const anchor = asked ? Math.min(asked.getTime() + PKT, today) : today

  const selected = periodStart(period, anchor)
  const rows = []
  for (let i = HISTORY[period] - 1; i >= 0; i--) {
    const start = addPeriods(period, selected, -i)
    rows.push({ start, end: addPeriods(period, start, 1), sales: 0, orders: 0, expenses: 0, net: 0, byCategory: {} })
  }
  const from = new Date(rows[0].start - PKT)
  const to = new Date(rows[rows.length - 1].end - PKT)
  const rowFor = (date) => {
    const t = date.getTime() + PKT
    return rows.find(r => t >= r.start && t < r.end)
  }

  const [delivered, expenses, open] = await Promise.all([
    prisma.order.findMany({
      where:  { status: 'delivered', statusHistory: { some: { status: 'delivered', at: { gte: from, lt: to } } } },
      select: {
        grandTotal: true, updatedAt: true,
        statusHistory: { where: { status: 'delivered' }, orderBy: { at: 'desc' }, take: 1, select: { at: true } },
      },
    }),
    prisma.expense.findMany({ where: { date: { gte: from, lt: to } }, select: { date: true, amount: true, category: true } }),
    prisma.order.aggregate({
      where:  { status: { in: ['placed', 'confirmed', 'processing', 'dispatched'] } },
      _sum:   { grandTotal: true },
      _count: { _all: true },
    }),
  ])

  for (const o of delivered) {
    const row = rowFor(o.statusHistory[0]?.at || o.updatedAt)
    if (!row) continue
    row.sales += o.grandTotal
    row.orders += 1
  }
  for (const e of expenses) {
    const row = rowFor(e.date)
    if (!row) continue
    row.expenses += e.amount
    row.byCategory[e.category] = (row.byCategory[e.category] || 0) + e.amount
  }

  return ok(res, {
    period,
    current:   wallDay(periodStart(period, today)),
    rows:      rows.map(r => ({ ...r, start: wallDay(r.start), end: wallDay(r.end), net: r.sales - r.expenses })),
    toCollect: { amount: open._sum.grandTotal ?? 0, orders: open._count._all },
  })
}
