import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { selectPublicQuotes, validateQuote, quoteKey } from '../src/lib/publicQuotes.js'
import vm from 'node:vm'
const catalogDir = new URL('../src/data/', import.meta.url)
const catalogSource = readFileSync(new URL('mockData.js', catalogDir), 'utf8')
  .replace(/^import (\w+) from ['"](.+?)['"]\s*;?$/gm,
    (_, name, file) => `const ${name} = ${readFileSync(new URL(file, catalogDir), 'utf8')};`)
  .replace(/\bexport /g, '')
const APPLE_PRODUCTS = vm.runInNewContext(catalogSource + ';APPLE_PRODUCTS;', {})

const PATH = process.argv[2] || 'src/data/publicPriceSnapshot.example.json'
const snapshot = JSON.parse(readFileSync(PATH, 'utf8'))
const now = Date.parse('2026-12-10T10:00:00+08:00')
const exact = { provider: 'jyes', kind: 'cash_buyback_quote', scope: 'variant', key: 'iphone-16',
  variant: '128G', low: 13090, high: 13090, currency: 'TWD',
  url: 'https://www.jyes.com.tw/recycle/Apple-iPhone-16', observedAt: '2026-12-10T09:00:00+08:00' }
const phone = { id: 'iphone-16', name: 'iPhone 16', category: 'iPhone' }
const family = { ...exact, scope: 'family', key: 'iPad Pro', kind: 'trade_in_max', provider: 'apple',
  url: 'https://www.apple.com/tw/shop/trade-in', variant: null }
assert(validateQuote(exact))
assert(!validateQuote({ ...exact, kind: 'confirmed_sales' }))
assert(!validateQuote({ ...exact, url: 'https://www.jyes.com.tw.example.com/' }))
assert(!validateQuote({ ...exact, observedAt: '2026-12-10' }))
assert(!validateQuote({ ...exact, high: 14000 }))
assert.equal(selectPublicQuotes([exact], phone, '128G', now).active.length, 1)
assert.equal(selectPublicQuotes([exact], phone, '256G', now).active.length, 0)
assert.equal(selectPublicQuotes([exact], { ...phone, id: 'iphone-16-pro' }, '128G', now).active.length, 0)
assert.equal(selectPublicQuotes([exact], phone, '128G', now + 15 * 86400000).outdated.length, 1)
assert.equal(selectPublicQuotes([exact], phone, '128G', now - 2 * 3600000).active.length, 0)
assert.equal(selectPublicQuotes([{ ...exact, sourceUpdatedAt: '2026-11-25T00:00:00+08:00' }], phone, '128G', now).outdated.length, 1)
assert.equal(selectPublicQuotes([exact, { ...exact, observedAt: '2026-12-08T00:00:00+08:00', low: 10000, high: 10000 }], phone, '128G', now).active[0].low, 13090)
assert.equal(selectPublicQuotes([family], { name: 'iPad Pro M5', category: 'iPad' }, '256G', now).active[0].scope, 'family')
assert.equal(selectPublicQuotes([family], { name: 'iPad Air M4', category: 'iPad' }, '256G', now).active.length, 0)

assert.equal(snapshot.schema, 1)
assert(snapshot.rows.every(validateQuote))
assert.equal(new Set(snapshot.rows.map(quoteKey)).size, snapshot.rows.length)
if (snapshot.rows.length) {
  const observed = Date.now()
  const variantRows = snapshot.rows.filter(row => row.scope === 'variant')
  const supported = variantRows.filter(row => APPLE_PRODUCTS.some(p => p.id === row.key && p.storages.includes(row.variant)))
  assert(supported.length >= 70, 'review snapshot must cover a useful set of observations')
  assert(snapshot.rows.every(row => Date.parse(row.observedAt) <= observed))
  console.log(JSON.stringify({ observations: snapshot.rows.length,
    exactVariantObservations: variantRows.length,
    supportedExactObservations: supported.length,
    supportedExactVariants: new Set(supported.map(row => row.key + ':' + row.variant)).size,
    skippedCatalogVariants: [...new Set(variantRows.filter(row => !supported.includes(row)).map(row => row.key + ':' + row.variant))],
    providers: Object.fromEntries([...new Set(snapshot.rows.map(r => r.provider))].map(p => [p, snapshot.rows.filter(r => r.provider === p).length]))
  }))
}
console.log('Public quotes: validation, URL origin, matching, attribution, dates and expiry pass.')
