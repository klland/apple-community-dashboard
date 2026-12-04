import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const data = new URL('../src/data/', import.meta.url)
const source = fs.readFileSync(new URL('mockData.js', data), 'utf8')
const code = source.replace(/^import (\w+) from ['"](.+?)['"]\s*;?$/gm,
  (_, name, file) => `const ${name} = ${fs.readFileSync(new URL(file, data), 'utf8')};`)
  .replace(/\bexport /g, '')
const overrides = JSON.parse(fs.readFileSync(new URL('marketAdjustments.json', data))).marketAvg

const estimateIphone = vm.runInNewContext(code + ';estimateIphoneDepreciation;', {})
assert.equal(estimateIphone({ name: 'iPhone 17' }, 50000, 12), 42000)
assert.equal(estimateIphone({ name: 'iPhone 17 Pro' }, 50000, 12), 39000)
assert.equal(estimateIphone({ name: 'iPhone 17 Pro Max' }, 50000, 12), 37000)
assert.equal(estimateIphone({ name: 'iPhone 17' }, 50000, 24), 37600)

function evaluate(at) {
  class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [at])) }
    static now() { return new Date(at).getTime() }
  }
  const context = vm.createContext({ Date: TestDate })
  vm.runInContext(code + ';this.products = APPLE_PRODUCTS;', context)
  return context.products
}

function validate(products, evaluatedAt) {
  const adjustmentCheckedAt = new Date(JSON.parse(fs.readFileSync(new URL('marketAdjustments.json', data))).meta.referenceReview.checkedAt)
  const adjustmentsActive = adjustmentCheckedAt <= new Date(evaluatedAt)
  let variants = 0
  for (const product of products) {
    let previous = 0
    for (const storage of product.storages) {
      const price = product.marketAvg[storage]
      const label = `${product.id}/${storage}`
      assert(Number.isFinite(price) && price > 0, `${label}: invalid price ${price}`)
      assert.equal(price % 100, 0, `${label}: not NT$100 units`)
      if (['iPhone', 'iPad'].includes(product.category)) {
        assert(price >= previous, `${label}: capacity inversion`)
      }
      const input = overrides[product.id]?.[storage]
      if (adjustmentsActive && Number.isFinite(input)) assert(price <= input, `${label}: override raised`)
      const ceiling = product.newProductPriceCeiling?.[storage]
      if (ceiling) assert(price <= ceiling, `${label}: exceeds new-price ceiling`)
      previous = price
      variants++
    }
  }
  return variants
}

// Evaluate the complete application module, including ordering and all guardrails.
const now = evaluate(new Date().toISOString())
const beforeExpiry = evaluate('2026-09-07T12:00:00+08:00')
const afterExpiry = evaluate('2026-09-16T12:00:00+08:00')
const variants = validate(now, new Date().toISOString())
validate(beforeExpiry, '2026-09-07T12:00:00+08:00')
validate(afterExpiry, '2026-09-16T12:00:00+08:00')
for (const product of beforeExpiry) {
  const future = afterExpiry.find(p => p.id === product.id)
  if (!future) continue
  for (const storage of product.storages) {
    assert(future.marketAvg[storage] <= product.marketAvg[storage],
      `${product.id}/${storage}: source expiry raises price`)
  }
}
const standard13 = beforeExpiry.find(p => p.name === 'iPhone 13')
assert(standard13.marketAvg['256G'] > 3600, 'SE must not cap iPhone 13')
const septemberReleases = {
  'iphone-18-pro': { '256G': 44900, '512G': 51900, '1T': 66900, '2T': 88900 },
  'iphone-18-pro-max': { '256G': 49900, '512G': 56900, '1T': 71900, '2T': 93900 },
  'apple-watch-s12': { '42mm': 13900, '46mm': 15400 },
  'apple-watch-ultra-4': { '鈦金屬': 27900 },
  'airpods-5': { 'USB-C 充電盒': 4490, '無線充電盒': 5190 },
  'mac-mini-m6': { '16G/256G': 29900 },
  'mac-mini-m5-pro': { '24G/512G': 59900 },
  'mac-studio-m5-max': { '36G/512G': 84900 },
  'mac-studio-m5-ultra': { '96G/1T': 199900 },
}
const released = evaluate('2026-10-03T12:00:00+08:00')
assert.equal(new Set(released.map(p => p.id)).size, released.length, 'duplicate product IDs')
for (const [id, prices] of Object.entries(septemberReleases)) {
  const product = released.find(p => p.id === id)
  assert(product, `${id}: missing release`)
  assert.equal(product.referenceStatus, 'new_product_estimate')
  assert(product.sourceUrl.startsWith('https://www.apple.com/tw/'))
  assert.deepEqual(JSON.parse(JSON.stringify(product.launchPrice)), prices)
  assert.equal(product.storages.length, Object.keys(prices).length)
  for (const storage of product.storages) {
    assert(product.marketAvg[storage] < prices[storage], `${id}: estimate must be below new price`)
  }
  assert(!beforeExpiry.some(p => p.id === id), `${id}: shown before release`)
}
validate(released, '2026-10-03T12:00:00+08:00')
assert.equal(released.find(p => p.id === 'apple-watch-ultra-4').marketAvg['鈦金屬'], 24000)
assert.equal(released.find(p => p.id === 'airpods-5').marketAvg['USB-C 充電盒'], 3800)
assert.equal(released.find(p => p.id === 'airpods-5').marketAvg['無線充電盒'], 4300)
const novemberReleases = {
  'macbook-pro-14-m6': { '16G/1T': 64900 },
  'macbook-pro-14-m5-pro-proled': { '24G/1T': 97900 },
  'macbook-pro-16-m5-pro-proled': { '24G/1T': 114900 },
  'macbook-pro-14-m5-max-proled': { '36G/2T': 152900 },
  'macbook-pro-16-m5-max-proled': { '36G/2T': 159900 },
  'imac-m6-10c': { '16G/256G': 49900 },
  'imac-m6-12c': { '16G/256G': 57900 },
  'ipad-mini-a20-pro-wifi': { '128G': 22900, '256G': 26400, '512G': 33400 },
  'ipad-mini-a20-pro-cellular': { '128G': 27900, '256G': 31400, '512G': 38400 },
  'apple-tv-4k-4': { '標準版': 9900 },
}
const november = new Map(evaluate('2026-11-24T12:00:00+08:00').map(p => [p.id, p]))
for (const [id, prices] of Object.entries(novemberReleases)) {
  const product = november.get(id)
  assert(product, `${id}: missing release`)
  assert(!released.some(p => p.id === id), `${id}: shown before release`)
  assert.equal(product.referenceStatus, 'new_product_estimate')
  assert.match(product.sourceUrl, /^https:\/\/www\.apple\.com\/tw\//)
  assert.deepEqual(JSON.parse(JSON.stringify(product.launchPrice)), prices)
}
assert(november.get('imac-m6-12c').marketAvg['16G/256G'] > november.get('imac-m6-10c').marketAvg['16G/256G'])
const december = evaluate('2026-12-04T12:00:00+08:00')
const decemberPrices = new Map(december.map(product => [product.id, product.newProductPriceCeiling]))
assert.equal(decemberPrices.get('iphone-18-pro')['256G'], 39700, 'use lowest eligible retailer')
assert.equal(decemberPrices.get('mac-mini-m6')['16G/256G'], 27200, 'match exact Mac configuration')
assert.equal(decemberPrices.get('apple-watch-s12')['42mm'], 12700, 'match GPS aluminum watch')
const onDec7 = evaluate('2026-12-07T12:00:00+08:00').find(product => product.id === 'iphone-18-pro')
assert.equal(onDec7.newProductPriceCeiling['2T'], undefined, 'expire an individual old quote')
assert.equal(onDec7.newProductPriceCeiling['256G'], 39700, 'keep a newer quote from the same source')
assert.equal(december.find(product => product.id === 'apple-tv-4k-4').marketAvg['標準版'], 8700)
assert.equal(december.find(product => product.id === 'homepod-mini-2').marketAvg['標準版'], 4200)
const duo = december.find(product => product.id === 'iphone-duo')
for (const [storage, ceiling] of Object.entries({ '256G': 63000, '512G': 74000, '1T': 82500, '2T': 95000 })) {
  assert.equal(duo.referencePriceCeiling[storage], ceiling)
  assert(duo.marketAvg[storage] < ceiling, `Duo ${storage}: reference must stay below asking-price ceiling`)
}
assert.equal(duo.askingPriceCeiling['1T'], undefined, 'Duo 1T must not claim a direct listing sample')
for (const [id, storage] of [['macbook-pro-14-m6', '16G/1T'], ['imac-m6-10c', '16G/256G']]) {
  const earlier = november.get(id)
  const later = december.find(product => product.id === id)
  assert(earlier.marketAvg[storage] < earlier.launchPrice[storage], `${id}: estimate must be below launch price`)
  assert(later.marketAvg[storage] < earlier.marketAvg[storage], `${id}: estimate must decline with launch age`)
}
for (const storage of ['128G', '256G', '512G']) {
  assert(november.get('ipad-mini-a20-pro-cellular').marketAvg[storage] > november.get('ipad-mini-a20-pro-wifi').marketAvg[storage])
}
console.log(`Pricing pipeline passed: ${now.length} models, ${variants} variants; expiry regression passed.`)
