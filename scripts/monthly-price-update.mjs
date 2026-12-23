import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const mockDataPath = path.join(rootDir, 'src', 'data', 'mockData.js')
const adjustmentsPath = path.join(rootDir, 'src', 'data', 'marketAdjustments.json')
const realSignalsPath = path.join(rootDir, 'data', 'real-price-signals.json')
const changelogDir = path.join(rootDir, 'data', 'monthly-price-changelog')
const dryRun = process.argv.includes('--dry-run')
const forceRun = process.argv.includes('--force')
const onlyProduct = process.argv.find(arg => arg.startsWith('--only='))?.slice('--only='.length)

// 下表與 getAgeSlope 皆為「每月」漂移率（原始設計每月跑一次）。
// 2026-12-23 起實際流程改為每週一試算，套用前一律以
// monthlyToWeeklyRate 換算成週率，避免月率每週套一次、
// 冷門模型下跌被放大約 4.3 倍。換算採複利等值：
// 週率 = (1 + 月率) ^ (7 / 30.4375) - 1（30.4375 = 365.25/12 平均月天數），
// 連續套 4.348 週約等於原月率。
const categoryDrift = {
  iPhone: { min: -0.018, max: -0.005 },
  MacBook: { min: -0.014, max: -0.004 },
  iPad: { min: -0.014, max: -0.004 },
  'Apple Watch': { min: -0.016, max: -0.004 },
  AirPods: { min: -0.016, max: -0.005 },
  Mac: { min: -0.012, max: -0.003 },
  '其他': { min: -0.012, max: -0.003 },
}

function safeReadJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function monthlyToWeeklyRate(monthlyRate) {
  return Math.pow(1 + monthlyRate, 7 / 30.4375) - 1
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function hashCode(input) {
  let h = 0
  for (let i = 0; i < input.length; i += 1) h = ((h << 5) - h + input.charCodeAt(i)) | 0
  return Math.abs(h)
}

function loadProductCatalog() {
  const directory = path.dirname(mockDataPath)
  const source = fs.readFileSync(mockDataPath, 'utf8')
    .replace(/^import (\w+) from ['"](\.\/[\w-]+\.json)['"]\s*;?$/gm,
      (_, name, file) => `const ${name} = ${JSON.stringify(JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')))};`)
    .replace(/^export /gm, '')
  return vm.runInNewContext(`${source}\nAPPLE_PRODUCTS`, {}, { filename: mockDataPath })
}

function productLine(id, category) {
  if (category === 'Apple Watch') {
    if (id.includes('ultra')) return 'apple-watch-ultra'
    if (id.includes('-se')) return 'apple-watch-se'
    if (id.includes('-s')) return 'apple-watch-series'
  }

  const matchers = [
    [/^(iphone)-\d+-(pro-max|pro|plus)$/, '$1-$2'],
    [/^(iphone)-\d+$/, '$1-standard'],
    [/^(ipad-pro)-m\d+-(11|13)$/, '$1-$2'],
    [/^(ipad-air)-m\d+-(11|13)$/, '$1-$2'],
    [/^(macbook-air)-m\d+-(13|15)$/, '$1-$2'],
    [/^(macbook-pro)-(13|14|16)-m\d+(-pro|-max)?$/, '$1-$2$3'],
    [/^(mac-mini)-m\d+(-pro)?$/, '$1$2'],
    [/^(mac-studio)-m\d+-(max|ultra)$/, '$1-$2'],
    [/^(imac)-m\d+$/, '$1'],
  ]

  for (const [matcher, replacement] of matchers) {
    if (matcher.test(id)) return id.replace(matcher, replacement)
  }
  return id
}

function storageTier(storage) {
  const mm = /^(\d+)mm$/.exec(storage)
  if (mm) return Number(mm[1]) <= 42 ? 'small' : 'large'
  return storage
}

function previousGeneration(product, products) {
  const line = productLine(product.id, product.category)
  return products
    .filter(candidate =>
      candidate.id !== product.id
      && candidate.category === product.category
      && productLine(candidate.id, candidate.category) === line
      && candidate.launchDate < product.launchDate,
    )
    .sort((a, b) => b.launchDate.localeCompare(a.launchDate))[0]
}

function hasNewerGeneration(product, products) {
  const line = productLine(product.id, product.category)
  return products.some(candidate =>
    candidate.category === product.category
    && productLine(candidate.id, candidate.category) === line
    && candidate.launchDate > product.launchDate,
  )
}

function matchingStorage(product, previous, storage) {
  if (previous.marketAvg[storage]) return storage
  const tier = storageTier(storage)
  return previous.storages.find(candidate => storageTier(candidate) === tier) ?? previous.storages[0]
}

function parseIsoDate(text) {
  const d = new Date(text)
  if (Number.isNaN(d.getTime())) return null
  return d
}

function monthsSince(fromDate, toDate) {
  const years = toDate.getUTCFullYear() - fromDate.getUTCFullYear()
  const months = toDate.getUTCMonth() - fromDate.getUTCMonth()
  return years * 12 + months
}

function isWithinProductWindow(product, now) {
  const launchDate = parseIsoDate(product.launchDate)
  if (!launchDate) return false
  const cutoff = new Date(now)
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 5)
  return launchDate >= cutoff
}

function getAgeSlope(months) {
  if (months < 6) return { min: -0.010, max: 0 }
  if (months < 18) return { min: -0.018, max: -0.004 }
  if (months < 36) return { min: -0.014, max: -0.005 }
  if (months < 72) return { min: -0.010, max: -0.003 }
  return { min: -0.006, max: -0.001 }
}

function roundToHundred(value) {
  return Math.round(value / 100) * 100
}

function getFloorRatio(category, ageMonths) {
  const base = category === 'Mac' || category === 'MacBook' ? 0.12 : 0.08
  if (ageMonths > 84) return base * 0.65
  if (ageMonths > 60) return base * 0.75
  return base
}

function buildTodayContext() {
  const now = new Date()
  const utcYear = now.getUTCFullYear()
  const utcMonth = `${now.getUTCMonth() + 1}`.padStart(2, '0')
  const utcDate = `${now.getUTCDate()}`.padStart(2, '0')
  // ISO 週次（週一為一週之始），供每週試算的 hash 種子與重跑 guard 使用。
  const isoDay = new Date(Date.UTC(utcYear, now.getUTCMonth(), now.getUTCDate()))
  const dayNum = isoDay.getUTCDay() || 7
  isoDay.setUTCDate(isoDay.getUTCDate() + 4 - dayNum)
  const isoYear = isoDay.getUTCFullYear()
  const isoWeek = Math.ceil((((isoDay - Date.UTC(isoYear, 0, 1)) / 86400000) + 1) / 7)
  return {
    now,
    monthKey: `${utcYear}-${utcMonth}`,
    weekKey: `${isoYear}-W${String(isoWeek).padStart(2, '0')}`,
    isoDate: `${utcYear}-${utcMonth}-${utcDate}`,
    monthIndex: utcYear * 12 + now.getUTCMonth(),
  }
}

// iPhone 折舊上限：原為前端 mockData.js 載入時靜默取 min，
// 造成使用者確認價與網站顯示價不同。2026-12-23 起移到試算端，
// proposal 產生時就套用，使用者確認的即最終顯示價。
// 公式與前端 estimateIphoneDepreciation 相同，試算端為唯一來源。
function firstYearIphoneDrop(productName) {
  if (productName.includes('Pro Max')) return 13000
  if (productName.includes('Pro')) return 11000
  return 8000
}

function cumulativeIphoneDrop(monthsOld, firstYearDrop) {
  const yearlyFactors = [1, 0.55, 0.35, 0.22, 0.14, 0.1]
  let remainingMonths = monthsOld
  let drop = 0
  for (const factor of yearlyFactors) {
    if (remainingMonths <= 0) break
    const monthsInYear = Math.min(12, remainingMonths)
    drop += firstYearDrop * factor * (monthsInYear / 12)
    remainingMonths -= monthsInYear
  }
  if (remainingMonths > 0) {
    drop += firstYearDrop * 0.08 * (remainingMonths / 12)
  }
  return drop
}

function estimateIphoneDepreciation(product, launch, now) {
  const launched = new Date(`${product.launchDate}T00:00:00+08:00`)
  const monthsOld = Math.max(0, (now - launched) / (1000 * 60 * 60 * 24 * 30.4375))
  const firstYearDrop = product.name.startsWith('iPhone SE')
    ? Math.min(8000, launch * 0.3)
    : firstYearIphoneDrop(product.name)
  const expectedDrop = cumulativeIphoneDrop(monthsOld, firstYearDrop)
  return Math.round(Math.max(500, launch * 0.1, launch - expectedDrop) / 100) * 100
}

function toHundredFloor(price) {
  return Math.floor(price / 100) * 100
}

function realSignalWeight(signal) {
  if (!signal || !signal.median || !signal.count) return 0
  const recencyDate = parseIsoDate(signal.updatedAt)
  const recencyPenalty = recencyDate
    ? clamp((Date.now() - recencyDate.getTime()) / (1000 * 60 * 60 * 24 * 120), 0, 1)
    : 1
  const freshness = 1 - recencyPenalty
  const volume = clamp(signal.count / 40, 0, 1)
  return 0.45 * freshness * volume
}

// 硬性單調約束（2026-12-23 使用者確認）：
// 1. 同型號小容量一定要比大容量便宜（依目錄 storages 順序）。
// 2. 同產品線舊型號一定要比新型號便宜（只比同容量）。
// 全部候選價算完後才執行；違反時只下修較小／較舊的一邊，
// 至少差 100，迭代到全部合規為止。回傳修正清單供 proposal 揭露。
function enforceMonotonic(products, overrides) {
  const corrections = []
  const priceOf = (id, storage) => overrides[id]?.[storage]
  const lowerTo = (product, storage, cap, reason) => {
    const current = priceOf(product.id, storage)
    if (!Number.isFinite(current) || current <= cap) return false
    const next = Math.max(100, cap)
    if (next >= current) return false
    overrides[product.id][storage] = next
    corrections.push({ id: product.id, storage, from: current, to: next, reason })
    return true
  }

  for (let pass = 0; pass < 50; pass += 1) {
    let changed = false

    // 容量順序：由大到小掃，小容量必須 < 大容量
    for (const p of products) {
      const storages = p.storages.filter(s => Number.isFinite(priceOf(p.id, s)))
      for (let i = storages.length - 2; i >= 0; i -= 1) {
        const bigger = priceOf(p.id, storages[i + 1])
        if (lowerTo(p, storages[i], bigger - 100, 'capacity_order')) changed = true
      }
    }

    // 世代順序：同產品線，舊款同容量（或同級距）必須 < 新款
    const lines = new Map()
    for (const p of products) {
      const line = productLine(p.id, p.category)
      if (!lines.has(line)) lines.set(line, [])
      lines.get(line).push(p)
    }
    for (const group of lines.values()) {
      const sorted = [...group].sort((a, b) => b.launchDate.localeCompare(a.launchDate))
      for (let i = 1; i < sorted.length; i += 1) {
        const newer = sorted[i - 1]
        const older = sorted[i]
        for (const storage of older.storages) {
          if (!Number.isFinite(priceOf(older.id, storage))) continue
          // 世代比較只比同容量；新款沒有這個容量就不硬配，
          // 避免拿舊款大容量去比新款小容量而誤壓價格。
          if (!newer.storages.includes(storage)) continue
          const newerPrice = priceOf(newer.id, storage)
          if (!Number.isFinite(newerPrice)) continue
          if (lowerTo(older, storage, newerPrice - 100, 'generation_order')) changed = true
        }
      }
    }

    if (!changed) break
  }
  return corrections
}

function main() {
  const allProducts = loadProductCatalog()
  const nowCtx = buildTodayContext()
  const activeProducts = allProducts.filter(product => isWithinProductWindow(product, nowCtx.now))
  const products = onlyProduct
    ? activeProducts.filter(product => product.id === onlyProduct)
    : activeProducts
  if (products.length === 0) {
    throw new Error('找不到產品資料，請檢查 mockData.js 格式。')
  }

  const existingAdjustments = safeReadJson(adjustmentsPath, { meta: {}, marketAvg: {} })
  // 每週試算：同一週已套用過才擋重跑（原為同月 guard）。
  // proposal 未經使用者確認套用前 meta.week 不會更新，同週可重跑試算。
  if (!dryRun && !forceRun && existingAdjustments.meta?.week === nowCtx.weekKey) {
    console.log(`[monthly-price-update] week=${nowCtx.weekKey} already updated; use --force to run again.`)
    return
  }
  const existingOverrides = existingAdjustments.marketAvg || {}
  const realSignals = safeReadJson(realSignalsPath, { products: {} }).products || {}
  const nextOverrides = structuredClone(existingOverrides)
  const oldValues = new Map()

  for (const p of products) {
    const launchDate = parseIsoDate(p.launchDate)
    if (!launchDate) continue
    const ageMonths = Math.max(0, monthsSince(launchDate, nowCtx.now))
    const categoryRange = categoryDrift[p.category] || categoryDrift['其他']
    const ageRange = getAgeSlope(ageMonths)
    // 品類與機齡區間先平均（月率），再換算成週率套用。
    const slopeMin = monthlyToWeeklyRate((categoryRange.min + ageRange.min) / 2)
    const slopeMax = monthlyToWeeklyRate((categoryRange.max + ageRange.max) / 2)
    const previous = previousGeneration(p, activeProducts)
    const replaced = hasNewerGeneration(p, activeProducts)

    for (const storage of p.storages) {
      const baseMarket = p.marketAvg[storage]
      if (!Number.isFinite(baseMarket) || baseMarket <= 0) {
        throw new Error(`Invalid catalog reference: ${p.id}/${storage}`)
      }
      const oldValue = existingOverrides[p.id]?.[storage] ?? baseMarket
      const launchPrice = p.launchPrice[storage] ?? oldValue
      // hash 種子改用週次：每週在區間內取不同漂移率，
      // 不再同月固定同一個月率連續套四次。
      const storageSeed = hashCode(`${p.id}:${storage}:${nowCtx.weekKey}`)
      const localDrift = slopeMin + ((storageSeed % 97) / 96) * (slopeMax - slopeMin)
      // clamp 上下限同步由月率 -2.5%~+0.5% 換算為週率（約 -0.58%~+0.11%）。
      let pct = clamp(localDrift, monthlyToWeeklyRate(-0.025), monthlyToWeeklyRate(0.005))

      let candidate = roundToHundred(oldValue * (1 + pct))
      const floor = roundToHundred(Math.max(500, launchPrice * getFloorRatio(p.category, ageMonths)))
      const ceiling = roundToHundred(launchPrice * 1.08)
      candidate = clamp(candidate, floor, ceiling)

      // 新一代已存在時，舊款逐週朝「目前前一代」的價帶靠攏
      // （原每月靠攏 gap 的 8%，2026-12-23 改週節奏：
      // 1 - (1 - 0.08) ^ (7 / 30.4375) ≈ 每週 1.9%）。
      // 只會下修；若人工調價或成交資料已低於目標，不會被公式拉回去。
      if (replaced && previous) {
        const priorStorage = matchingStorage(p, previous, storage)
        const target = existingOverrides[previous.id]?.[priorStorage] ?? previous.marketAvg[priorStorage]
        if (target && candidate > target) {
          const gap = candidate - target
          const weeklyGapRate = 1 - Math.pow(1 - 0.08, 7 / 30.4375)
          const transitionStep = Math.max(100, roundToHundred(gap * weeklyGapRate))
          candidate = Math.max(target, candidate - transitionStep)
        }
      }

      const signal = realSignals[p.id]?.[storage]
      if (signal?.median) {
        const w = realSignalWeight(signal)
        candidate = roundToHundred(candidate * (1 - w) + Number(signal.median) * w)
      }
      // 以下上限原為前端靜默套用，現統一在 proposal 端套用，
      // 前端不再改寫確認價（世代/容量順序防線除外）。
      if (p.category === 'iPhone') {
        const launch = p.launchPrice?.[storage] ?? p.basePrice?.[storage]
        if (launch) {
          candidate = Math.min(candidate, estimateIphoneDepreciation(p, launch, nowCtx.now))
        }
      }
      const lowestNewPrice = p.newProductLowestPrice?.[storage]
      if (Number.isFinite(lowestNewPrice)) {
        // 二手均價上限：新品現金價的 88%（原前端 toSecondHandAverageCeiling）
        candidate = Math.min(candidate, toHundredFloor(lowestNewPrice * 0.88))
      } else {
        candidate = Math.min(candidate, p.newProductPriceCeiling?.[storage] ?? Infinity)
      }
      if (Number.isFinite(p.referencePriceCeiling?.[storage])) {
        candidate = Math.min(candidate, toHundredFloor(p.referencePriceCeiling[storage] * 0.97))
      }

      if (!nextOverrides[p.id]) nextOverrides[p.id] = {}
      nextOverrides[p.id][storage] = candidate
      oldValues.set(`${p.id}|${storage}`, oldValue)
    }
  }

  // 硬性單調約束在全部候選價（含訊號混合）算完後執行，
  // 變化清單以約束後的最終價與舊價比較。
  const monotonicCorrections = enforceMonotonic(products, nextOverrides)
  const changes = []
  for (const p of products) {
    for (const storage of p.storages) {
      const oldValue = oldValues.get(`${p.id}|${storage}`)
      const newValue = nextOverrides[p.id]?.[storage]
      if (!Number.isFinite(oldValue) || !Number.isFinite(newValue)) continue
      const delta = newValue - oldValue
      if (delta !== 0) {
        changes.push({
          id: p.id,
          storage,
          oldValue,
          newValue,
          pct: Number(((delta / oldValue) * 100).toFixed(2)),
        })
      }
    }
  }

  const output = {
    meta: {
      ...existingAdjustments.meta,
      lastUpdated: nowCtx.isoDate,
      month: nowCtx.monthKey,
      week: nowCtx.weekKey,
      totalProducts: products.length,
      changedItems: changes.length,
      note: 'Auto-updated by scripts/monthly-price-update.mjs',
    },
    marketAvg: nextOverrides,
  }

  if (!dryRun) {
    fs.mkdirSync(changelogDir, { recursive: true })
    fs.writeFileSync(
      path.join(changelogDir, `${nowCtx.monthKey}${onlyProduct ? `-${onlyProduct}` : ''}.proposal.json`),
      `${JSON.stringify({ status: 'pending_review', basis: 'model_estimate_not_market_evidence', generatedAt: nowCtx.isoDate, monotonicCorrections, changes, proposed: output }, null, 2)}\n`,
      'utf8',
    )
  }

  console.log(`[monthly-price-update] REVIEW ONLY week=${nowCtx.weekKey} month=${nowCtx.monthKey} proposed=${changes.length} monotonicCorrections=${monotonicCorrections.length} dryRun=${dryRun}; live prices unchanged`)
  for (const item of monotonicCorrections) {
    console.log(`  [monotonic:${item.reason}] ${item.id} ${item.storage}: ${item.from} -> ${item.to}`)
  }
  for (const item of changes.slice(0, 25)) {
    const sign = item.pct > 0 ? '+' : ''
    console.log(`- ${item.id} ${item.storage}: ${item.oldValue} -> ${item.newValue} (${sign}${item.pct}%)`)
  }
  if (changes.length > 25) {
    console.log(`... and ${changes.length - 25} more`)
  }
}

main()
