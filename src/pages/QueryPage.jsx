import { useState, useMemo, useEffect } from 'react'
import { APPLE_PRODUCTS, CATEGORIES, NEW_PRICE_SOURCE_STATUS, estimateIphoneDepreciation } from '../data/mockData'
import {
  estimateMacSpec,
  getDefaultMacSpec,
  getMacRuleMessages,
  getMacSpecConfig,
  isMacOptionDisabled,
  normalizeMacSpec,
} from '../data/macSpecRules'
import { Smartphone, Laptop, Tablet, Watch, Headphones, Monitor, Grid2x2, Package, TrendingDown, Activity, CircleDollarSign, Info, ChevronDown } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { getHistoricalAskingSummary, getMarketPrice, trackSearchEvent } from '../lib/supabase'
import { quantile } from '../lib/marketEvidence'
import askingPercentiles from '../data/askingPercentiles.json'
import historicalAskingSummary from '../data/historicalAskingSummary.json'
import './queryCompact.css'

const CATEGORY_ICONS = {
  '全部': Grid2x2,
  'iPhone': Smartphone,
  'MacBook': Laptop,
  'iPad': Tablet,
  'Apple Watch': Watch,
  'AirPods': Headphones,
  'Mac': Monitor,
  '其他': Package,
}

function formatMoney(value) {
  return value == null ? '—' : `$${value.toLocaleString()}`
}

function isLowLiquidityIphone(product, marketValue) {
  return product?.category === 'iPhone' && marketValue != null && marketValue < 3000
}

function getLowLiquidityRange(value) {
  if (value == null) return null
  const high = Math.max(1000, Math.ceil(value / 500) * 500)
  const low = Math.max(300, Math.floor(high * 0.45 / 100) * 100)
  return { low, high }
}

function formatMarketValue(product, value) {
  if (!isLowLiquidityIphone(product, value)) return formatMoney(value)
  const range = getLowLiquidityRange(value)
  return range ? `$${range.low.toLocaleString()} - $${range.high.toLocaleString()}` : '低流動性'
}

function getOfficialPrice(product, storage) {
  return product?.currentOfficialPrice?.[storage] ?? product?.basePrice?.[storage]
}

function getLaunchPrice(product, storage) {
  return product?.launchPrice?.[storage] ?? product?.basePrice?.[storage]
}

function ProductCategoryIcon({ category, ...props }) {
  switch (category) {
    case 'iPhone': return <Smartphone {...props} />
    case 'MacBook': return <Laptop {...props} />
    case 'iPad': return <Tablet {...props} />
    case 'Apple Watch': return <Watch {...props} />
    case 'AirPods': return <Headphones {...props} />
    case 'Mac': return <Monitor {...props} />
    default: return <Package {...props} />
  }
}

function getMonthsOld(product) {
  if (!product?.launchDate) return null
  return Math.max(0, Math.floor((new Date() - new Date(product.launchDate)) / (1000 * 60 * 60 * 24 * 30)))
}

function buildDepreciationTrend(product, storage, currentValue, options = {}) {
  if (!product || !storage) return []
  const launch = options.launchPrice ?? getLaunchPrice(product, storage)
  const current = currentValue ?? product.marketAvg[storage]
  const launchedAt = Date.parse(`${product.launchDate}T00:00:00+08:00`)
  if (!launch || !current || !Number.isFinite(launchedAt)) return []

  const daysOld = Math.max(0, (Date.now() - launchedAt) / 86400000)
  const monthsOld = daysOld / 30.4375
  const segments = Math.max(1, Math.min(5, Math.floor(daysOld)))
  const iphoneDrop = product.category === 'iPhone'
    ? launch - estimateIphoneDepreciation(product, launch, monthsOld) : 0
  return Array.from({ length: segments + 1 }, (_, idx) => {
    const pct = idx / segments
    const progress = iphoneDrop > 0
      ? (launch - estimateIphoneDepreciation(product, launch, monthsOld * pct)) / iphoneDrop
      : Math.pow(pct, 0.72)
    const elapsedDays = Math.floor(daysOld * pct)
    return {
      label: idx === 0 ? '上市' : idx === segments ? '現在' : daysOld < 180
        ? `第 ${elapsedDays} 天` : `${Math.floor(monthsOld * pct)} 個月`,
      price: idx === 0 ? launch : idx === segments ? current
        : Math.round((launch + (current - launch) * progress) / 100) * 100,
    }
  })
}

function buildReportedPriceTrend(rows) {
  const byDay = new Map()
  for (const row of rows) {
    const day = row.created_at?.slice(0, 10)
    if (!day) continue
    const prices = byDay.get(day) || []
    prices.push(Number(row.price))
    byDay.set(day, prices)
  }

  return [...byDay.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, prices]) => ({
      label: day.slice(5).replace('-', '/'),
      price: Math.round(quantile(prices, 0.5) / 100) * 100,
    }))
}

function buildStorageBars(product) {
  if (!product) return []
  return product.storages.map(storage => ({
    storage,
    market: product.marketAvg[storage],
    retail: getOfficialPrice(product, storage),
  })).filter(row => row.market && row.retail)
}

function getMarketCeiling(product, storage) {
  const ceiling = Math.min(
    product?.newProductPriceCeiling?.[storage] ?? Infinity,
    product?.referencePriceCeiling?.[storage] ?? Infinity,
  )
  return Number.isFinite(ceiling) ? ceiling : null
}

function capToMarketCeiling(value, ceiling) {
  if (value == null) return value
  return ceiling ? Math.min(value, ceiling) : value
}

function getPriceBand(product, avgValue, ceiling, storage) {
  if (!avgValue) return null
  const category = product?.category
  const isWatch = category === 'Apple Watch'
  const asking = product?.id && storage ? askingPercentiles.products?.[product.id]?.[storage] : null
  if (asking?.n >= (askingPercentiles.meta?.minSamples ?? 20)) {
    const target = capToMarketCeiling(avgValue, ceiling)
    const clamp = (value, min, max) => Math.min(Math.max(value, min), max)
    return {
      // Seller asking prices are not transaction prices: P75 is the asking
      // upper edge, P25 is discounted for negotiation. Both are clamped
      // relative to the reference estimate so sparse or shifted samples
      // cannot produce an implausibly wide or inverted band.
      low: Math.round(clamp(asking.p25 * 0.93, target * 0.82, target * 0.94) / 100) * 100,
      target,
      high: capToMarketCeiling(Math.round(clamp(asking.p75, target * 1.04, target * 1.15) / 100) * 100, ceiling),
      isWatch,
      asking: true,
      sampleCount: asking.n,
    }
  }
  const multipliers = {
    iPhone: { low: 0.86, high: 1.13 },
    MacBook: { low: 0.86, high: 1.12 },
    iPad: { low: 0.84, high: 1.14 },
    'Apple Watch': { low: 0.65, high: 1.15 },
    AirPods: { low: 0.78, high: 1.18 },
    Mac: { low: 0.84, high: 1.14 },
    其他: { low: 0.82, high: 1.15 },
  }[category] || { low: 0.85, high: 1.12 }
  const target = capToMarketCeiling(avgValue, ceiling)
  return {
    low: Math.round(target * multipliers.low / 100) * 100,
    target,
    high: capToMarketCeiling(Math.round(target * multipliers.high / 100) * 100, ceiling),
    isWatch,
  }
}

function getPrimaryMarketPrice(product) {
  return product?.marketAvg?.[product?.storages?.[0]]
}

function getIphoneGeneration(product) {
  const name = product?.name ?? ''
  const match = name.match(/^iPhone\s+(\d+)/)
  if (match) return Number(match[1])
  if (name.startsWith('iPhone SE')) return 'SE'
  if (/^iPhone\s+(X|XR|XS)/.test(name)) return 'X'
  return null
}

function getIphoneTier(product) {
  const name = product?.name ?? ''
  if (name.startsWith('iPhone SE')) return { key: 'se', name: 'iPhone SE', rank: 0 }
  if (/^iPhone\s+(X|XR|XS)/.test(name)) return { key: 'x', name: 'iPhone X 系列', rank: 1 }
  if (name.includes('Pro Max')) return { key: 'pro-max', name: 'iPhone Pro Max', rank: 4 }
  if (name.includes('Pro')) return { key: 'pro', name: 'iPhone Pro', rank: 3 }
  if (name.includes('Plus') || name.includes('Air')) return { key: 'plus-air', name: 'iPhone Plus / Air', rank: 2 }
  if (/iPhone\s+\d+e/.test(name)) return { key: 'e', name: 'iPhone e', rank: 0 }
  return { key: 'standard', name: 'iPhone 標準版', rank: 1 }
}

function getIphoneGenerationRank(generation) {
  if (typeof generation === 'number') return generation
  if (generation === 'X') return 10
  if (generation === 'SE') return 9
  return 0
}

function getProductVariantGroup(product, options = {}) {
  if (product?.category === 'iPhone' && options.iphoneGrouping) {
    const generation = getIphoneGeneration(product)
    if (!generation) return null

    if (options.iphoneGrouping === 'generation') {
      return {
        key: `iphone-generation-${generation}`,
        name: generation === 'SE' ? 'iPhone SE' : `iPhone ${generation} 世代`,
        kind: 'iphone-generation',
      }
    }

    const tier = getIphoneTier(product)
    return {
      key: `iphone-model-${tier.key}`,
      name: tier.name,
      kind: 'iphone-model',
    }
  }

  if (product?.category === 'MacBook') {
    const macBookProMatch = product.name.match(/^MacBook Pro (13吋|14吋|16吋)/)
    if (macBookProMatch) {
      return {
        key: `macbook-pro-${macBookProMatch[1]}`,
        name: `MacBook Pro ${macBookProMatch[1]}`,
        kind: 'macbook-pro',
      }
    }

    const macBookAirMatch = product.name.match(/^MacBook Air (13吋|15吋)/)
    if (macBookAirMatch) {
      return {
        key: `macbook-air-${macBookAirMatch[1]}`,
        name: `MacBook Air ${macBookAirMatch[1]}`,
        kind: 'macbook-air',
      }
    }

    if (product.name === 'MacBook Air M1') {
      return {
        key: 'macbook-air-13吋',
        name: 'MacBook Air 13吋',
        kind: 'macbook-air',
      }
    }
  }

  if (product?.category === 'iPad') {
    const iPadAirMatch = product.name.match(/^iPad Air (11吋|13吋)/)
    if (iPadAirMatch) {
      return {
        key: `ipad-air-${iPadAirMatch[1]}`,
        name: `iPad Air ${iPadAirMatch[1]}`,
        kind: 'ipad-air',
      }
    }

    if (product.name.startsWith('iPad Air 第')) {
      return {
        key: 'ipad-air-10.9吋',
        name: 'iPad Air 10.9吋',
        kind: 'ipad-air',
      }
    }

    const iPadProMatch = product.name.match(/^iPad Pro (11吋|13吋|12\.9吋)/)
    if (iPadProMatch) {
      const isLarge = iPadProMatch[1] === '13吋' || iPadProMatch[1] === '12.9吋'
      return {
        key: isLarge ? 'ipad-pro-large' : 'ipad-pro-11吋',
        name: isLarge ? 'iPad Pro 13吋 / 12.9吋' : 'iPad Pro 11吋',
        kind: 'ipad-pro',
      }
    }

    if (product.name.startsWith('iPad mini ')) {
      return {
        key: 'ipad-mini',
        name: 'iPad mini',
        kind: 'ipad-mini',
      }
    }

    if (/^iPad 第\d+代/.test(product.name)) {
      return {
        key: 'ipad',
        name: 'iPad',
        kind: 'ipad',
      }
    }
  }

  if (product?.category === 'Mac') {
    if (product.name.startsWith('Mac mini ')) {
      return {
        key: 'mac-mini',
        name: 'Mac mini',
        kind: 'mac',
      }
    }
    if (product.name.startsWith('Mac Studio ')) {
      return {
        key: 'mac-studio',
        name: 'Mac Studio',
        kind: 'mac',
      }
    }
    if (product.name.startsWith('iMac ')) {
      return {
        key: 'imac',
        name: 'iMac',
        kind: 'mac',
      }
    }
    if (product.name.startsWith('Mac Pro ')) {
      return {
        key: 'mac-pro',
        name: 'Mac Pro',
        kind: 'mac',
      }
    }
  }

  if (product?.category === 'Apple Watch') {
    if (product.name.startsWith('Apple Watch Ultra')) {
      return {
        key: 'apple-watch-ultra',
        name: 'Apple Watch Ultra',
        kind: 'watch-ultra',
      }
    }

    if (product.name.startsWith('Apple Watch Series ')) {
      return {
        key: 'apple-watch-series',
        name: 'Apple Watch Series',
        kind: 'watch-series',
      }
    }

    if (product.name.startsWith('Apple Watch SE')) {
      return {
        key: 'apple-watch-se',
        name: 'Apple Watch SE',
        kind: 'watch-se',
      }
    }
  }

  return null
}

function getVariantLabel(product, options = {}) {
  const group = getProductVariantGroup(product, options)
  if (!group) return product?.name ?? ''
  if (group.kind === 'iphone-generation') {
    if (product.name.startsWith('iPhone SE')) return product.name.replace('iPhone ', '')
    if (/^iPhone\s+(X|XR|XS)/.test(product.name)) return product.name.replace('iPhone ', '')
    return product.name.replace(/^iPhone\s+\d+\s*/, '') || '標準版'
  }
  if (group.kind === 'iphone-model') {
    const generation = getIphoneGeneration(product)
    const tier = getIphoneTier(product)
    if (!generation) return product.name
    if (tier.key === 'standard') return `${generation}`
    if (tier.key === 'e') return `${generation}e`
    if (tier.key === 'se') return product.name.replace('iPhone ', '')
    if (tier.key === 'x') return product.name.replace('iPhone ', '')
    return product.name.replace('iPhone ', '')
  }
  if (group.kind === 'macbook-air') {
    if (product.name === 'MacBook Air M1') return 'M1'
    return product.name.replace(/^MacBook Air (13吋|15吋) /, '')
  }
  if (group.kind === 'ipad-air') {
    return product.name.replace(/^iPad Air (?:11吋|13吋) /, '').replace('iPad Air ', '')
  }
  if (group.kind === 'ipad-pro') {
    return product.name.replace(/^iPad Pro (11吋|13吋|12\.9吋) /, '')
  }
  if (group.kind === 'ipad-mini') {
    return product.name.replace('iPad mini ', '')
  }
  if (group.kind === 'ipad') {
    return product.name.replace('iPad ', '')
  }
  if (group.kind === 'watch-ultra') {
    return product.name.replace('Apple Watch ', '')
  }
  if (group.kind === 'watch-series') {
    return product.name.replace('Apple Watch ', '')
  }
  if (group.kind === 'watch-se') {
    return product.name.replace('Apple Watch SE ', '') || 'SE'
  }
  return product.name.replace(`${group.name} `, '')
}

function getVariantSortValue(product, options = {}) {
  if (product?.category === 'iPhone') {
    const generation = getIphoneGeneration(product) ?? 0
    const tier = getIphoneTier(product)
    if (options.iphoneGrouping === 'generation') return tier.rank
    return getIphoneGenerationRank(generation) * 10 + tier.rank
  }

  const label = getVariantLabel(product, options)
  const chip = label.match(/M(\d+)/)
  const generation = chip ? Number(chip[1]) : 0
  const tier = label.includes('Ultra')
    ? 3
    : label.includes('Max')
      ? 2
      : label.includes('Pro')
        ? 1
        : 0
  return generation * 10 + tier
}

function buildProductEntries(products, options = {}) {
  const entries = []
  const groups = new Map()

  for (const product of products) {
    const group = getProductVariantGroup(product, options)
    if (!group) {
      entries.push({ type: 'product', key: product.id, product })
      continue
    }

    if (!groups.has(group.key)) {
      const entry = {
        type: 'variant-group',
        key: group.key,
        name: group.name,
        category: product.category,
        variants: [],
      }
      groups.set(group.key, entry)
      entries.push(entry)
    }
    groups.get(group.key).variants.push(product)
  }

  for (const group of groups.values()) {
    group.variants.sort((a, b) => getVariantSortValue(b, options) - getVariantSortValue(a, options)
      || b.launchDate.localeCompare(a.launchDate))
  }

  if (options.iphoneGrouping) {
    const modelOrder = {
      'pro-max': 70,
      pro: 60,
      'plus-air': 50,
      standard: 40,
      e: 30,
      se: 20,
      x: 10,
    }

    entries.sort((a, b) => {
      const productA = a.type === 'product' ? a.product : a.variants[0]
      const productB = b.type === 'product' ? b.product : b.variants[0]
      if (options.iphoneGrouping === 'generation') {
        return getIphoneGenerationRank(getIphoneGeneration(productB)) - getIphoneGenerationRank(getIphoneGeneration(productA))
      }
      return (modelOrder[getIphoneTier(productB).key] ?? 0) - (modelOrder[getIphoneTier(productA).key] ?? 0)
    })
  }

  return entries
}

function getEntryPrimaryPrice(entry) {
  if (entry.type === 'product') return getPrimaryMarketPrice(entry.product)
  const prices = entry.variants.map(getPrimaryMarketPrice).filter(Boolean)
  return prices.length ? Math.min(...prices) : null
}

function isEntrySelected(entry, selectedProduct) {
  if (!selectedProduct) return false
  if (entry.type === 'product') return entry.product.id === selectedProduct.id
  return entry.variants.some(product => product.id === selectedProduct.id)
}

export default function QueryPage() {
  const [search, setSearch] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('全部')
  const [iphoneGrouping, setIphoneGrouping] = useState('generation')
  const initialProduct = APPLE_PRODUCTS.find(p => p.id === 'iphone-16-pro') ?? APPLE_PRODUCTS[0]
  const [selectedProduct, setSelectedProduct] = useState(initialProduct)
  const [selectedStorage, setSelectedStorage] = useState(initialProduct?.storages[0] ?? '')
  const [selectedMacSpec, setSelectedMacSpec] = useState(null)
  const [liveAvg, setLiveAvg] = useState(null)   // null = 尚未載入, false = 無資料
  const [liveDailyPrices, setLiveDailyPrices] = useState([])
  const [showMobileCharts, setShowMobileCharts] = useState(false)
  const [avgLoading, setAvgLoading] = useState(false)
  const [liveHistoricalAsking, setLiveHistoricalAsking] = useState(null)

  const filtered = useMemo(() => {
    return APPLE_PRODUCTS.filter(p => {
      const matchCat = selectedCategory === '全部' || p.category === selectedCategory
      const matchSearch = p.name.toLowerCase().includes(search.toLowerCase())
      return matchCat && matchSearch
    })
  }, [search, selectedCategory])

  const productEntries = useMemo(
    () => buildProductEntries(filtered, selectedCategory === 'iPhone' ? { iphoneGrouping } : {}),
    [filtered, selectedCategory, iphoneGrouping]
  )

  const macConfig = useMemo(
    () => getMacSpecConfig(selectedProduct?.id),
    [selectedProduct?.id]
  )

  useEffect(() => {
    const query = search.trim()
    if (query.length < 2) return
    const id = setTimeout(() => {
      void trackSearchEvent({ eventType: 'search', query, resultCount: filtered.length })
    }, 700)
    return () => clearTimeout(id)
  }, [search, filtered.length])

  useEffect(() => {
    if (filtered.length === 0) {
      setSelectedProduct(null)
      setSelectedStorage('')
      setLiveAvg(null)
      setLiveDailyPrices([])
      return
    }

    if (!selectedProduct || !filtered.some(product => product.id === selectedProduct.id)) {
      const nextProduct = filtered[0]
      setSelectedProduct(nextProduct)
      setSelectedStorage(nextProduct.storages[0])
      setLiveAvg(null)
      setLiveDailyPrices([])
    }
  }, [filtered, selectedProduct])

  useEffect(() => {
    if (!macConfig) {
      setSelectedMacSpec(null)
      return
    }

    setSelectedStorage(macConfig.baseStorage)
    setSelectedMacSpec(getDefaultMacSpec(macConfig))
    setLiveAvg(null)
    setLiveDailyPrices([])
  }, [macConfig])

  function selectProduct(product) {
    void trackSearchEvent({ eventType: 'product_view', product })
    setSelectedProduct(product)
    const config = getMacSpecConfig(product.id)
    setSelectedStorage(config?.baseStorage ?? product.storages[0])
    setSelectedMacSpec(config ? getDefaultMacSpec(config) : null)
    setLiveAvg(null)
    setLiveDailyPrices([])
  }

  function changeStorage(storage) {
    if (selectedProduct) {
      void trackSearchEvent({ eventType: 'storage_select', product: selectedProduct, storage })
    }
    setSelectedStorage(storage)
    setLiveAvg(null)
  }

  function changeMacSpec(key, value) {
    if (!macConfig) return
    setSelectedMacSpec(current => normalizeMacSpec(macConfig, {
      ...(current ?? getDefaultMacSpec(macConfig)),
      [key]: value,
    }))
  }

  useEffect(() => {
    setLiveHistoricalAsking(null)
    if (!selectedProduct?.id || !selectedStorage) return
    let cancelled = false
    getHistoricalAskingSummary(selectedProduct.id, selectedStorage)
      .then(result => { if (!cancelled && result) setLiveHistoricalAsking(result) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [selectedProduct?.id, selectedStorage])

  // 每次型號或容量改變時，從 Supabase 撈最新均價
  useEffect(() => {
    if (!selectedProduct || !selectedStorage) return
    let cancelled = false
    const loadingId = setTimeout(() => {
      if (!cancelled) setAvgLoading(true)
    }, 0)
    getMarketPrice(selectedProduct.name, selectedStorage).then(result => {
      if (cancelled) return
      // Only reviewed independent evidence can replace the model estimate.
      setLiveAvg(result)
      setLiveDailyPrices(result.reportRows)
      setAvgLoading(false)
    }).catch(() => {
      if (cancelled) return
      setLiveAvg(false)
      setLiveDailyPrices([])
      setAvgLoading(false)
    })
    return () => {
      cancelled = true
      clearTimeout(loadingId)
    }
  }, [selectedProduct, selectedStorage])

  // loading 中沿用 mockData，載入完才切換（避免數字閃跳）。
  // 真實成交優先於模型預設；新品通路最低價只作為二手價的單向上限。
  const adjustedReference = selectedProduct && selectedStorage
    ? selectedProduct.marketAvg[selectedStorage]
    : null
  const marketCeiling = selectedProduct && selectedStorage
    ? getMarketCeiling(selectedProduct, selectedStorage)
    : null
  const hasConfirmedPrice = !avgLoading && liveAvg?.basis === 'confirmed_sales' && liveAvg.avg != null
  const avgRaw = selectedProduct && selectedStorage
    ? capToMarketCeiling(liveAvg?.avg != null && !avgLoading
        ? liveAvg.avg
        : adjustedReference, hasConfirmedPrice ? null : marketCeiling)
    : null
  const avgValue = avgRaw == null || hasConfirmedPrice ? avgRaw : Math.round(avgRaw / 100) * 100
  const retail = selectedProduct && selectedStorage ? getOfficialPrice(selectedProduct, selectedStorage) : null
  const normalizedMacSpec = macConfig && selectedMacSpec
    ? normalizeMacSpec(macConfig, selectedMacSpec)
    : null
  const macEstimate = macConfig && normalizedMacSpec
    ? estimateMacSpec({
        config: macConfig,
        spec: normalizedMacSpec,
        baseMarket: avgValue,
        baseRetail: retail,
      })
    : null
  const displayAvgValue = hasConfirmedPrice && !macEstimate?.marketAddOn
    ? avgValue : macEstimate?.estimatedMarket ?? avgValue
  const displayRetail = macEstimate?.estimatedRetail ?? retail
  const lowLiquidityIphone = isLowLiquidityIphone(selectedProduct, displayAvgValue)
  const lowLiquidityRange = lowLiquidityIphone ? getLowLiquidityRange(displayAvgValue) : null
  const isLiveMarketPrice = Boolean(liveAvg?.avg != null && !avgLoading)
  const launchReferencePrice = selectedProduct && selectedStorage ? getLaunchPrice(selectedProduct, selectedStorage) : null
  const discount = isLiveMarketPrice && liveAvg.basis === 'confirmed_sales' && !macEstimate?.marketAddOn
    && !lowLiquidityIphone && liveAvg.avg > 0 && liveAvg.avg < retail
    ? Math.round((1 - liveAvg.avg / retail) * 100) : null
  const evidenceLabel = macEstimate?.marketAddOn > 0 ? '規格加值估價' : isLiveMarketPrice
    ? liveAvg.basis === 'confirmed_sales' ? '已審核成交行情' : '近期刊登行情'
    : '參考行情'
  const monthsOld = getMonthsOld(selectedProduct)
  const reportedPriceTrend = buildReportedPriceTrend(liveDailyPrices)
  const hasReportedTrend = isLiveMarketPrice && liveAvg.basis === 'confirmed_sales' && !macEstimate?.marketAddOn && reportedPriceTrend.length >= 2
  const staticHistoricalAsking = selectedProduct?.id && selectedStorage
    ? historicalAskingSummary.products?.[selectedProduct.id]?.[selectedStorage] : null
  const historicalAsking = liveHistoricalAsking ?? staticHistoricalAsking
  const historicalAskingTrend = (historicalAsking?.monthly ?? []).map(row => ({
    label: `${Number(row.month.slice(5))}月`,
    price: row.median,
    sampleCount: row.n,
  }))
  const hasHistoricalAskingTrend = historicalAskingTrend.length >= 2
  const [trendView, setTrendView] = useState('depreciation')
  const showReportedTrend = hasReportedTrend && trendView === 'sales'
  const showHistoricalAskingTrend = hasHistoricalAskingTrend && trendView === 'asking'
  const depreciationTrend = showReportedTrend ? reportedPriceTrend
    : showHistoricalAskingTrend ? historicalAskingTrend
    : buildDepreciationTrend(selectedProduct, selectedStorage, displayAvgValue, {
        launchPrice: launchReferencePrice + (macEstimate?.estimatedRetail - retail || 0),
      })
  const storageBars = buildStorageBars(selectedProduct).map(row => row.storage === selectedStorage
    ? { ...row, market: displayAvgValue, retail: displayRetail } : row)
  const empiricalRange = isLiveMarketPrice && (!macEstimate || macEstimate.marketAddOn === 0) ? liveAvg.range : null
  const selectedSpecCeiling = macEstimate?.rows.length ? null : marketCeiling
  const trialCap = Math.min(displayRetail ?? Infinity, selectedSpecCeiling ?? Infinity, macEstimate?.newProductGuardrail ?? Infinity)
  const adviceCeiling = Number.isFinite(trialCap) ? trialCap : null
  const rangeCeiling = hasConfirmedPrice ? null : marketCeiling
  const priceBand = lowLiquidityIphone ? null : empiricalRange ? {
    low: capToMarketCeiling(empiricalRange.low, rangeCeiling), target: displayAvgValue,
    high: capToMarketCeiling(empiricalRange.high, rangeCeiling), isWatch: selectedProduct.category === 'Apple Watch', observed: true,
  } : getPriceBand(selectedProduct, displayAvgValue, adviceCeiling, selectedStorage)
  const categoryProducts = selectedProduct
    ? APPLE_PRODUCTS.filter(p => p.category === selectedProduct.category)
    : []
  const selectedGroupingOptions = selectedProduct?.category === 'iPhone' ? { iphoneGrouping } : {}
  const categoryEntries = buildProductEntries(categoryProducts, selectedGroupingOptions)
  const categoryPrices = categoryEntries.map(getEntryPrimaryPrice).filter(Boolean)
  const maxCategoryPrice = Math.max(...categoryPrices, 1)
  const selectedVariantGroup = getProductVariantGroup(selectedProduct, selectedGroupingOptions)
  const selectedGroupVariants = selectedVariantGroup
    ? APPLE_PRODUCTS
        .filter(product => getProductVariantGroup(product, selectedGroupingOptions)?.key === selectedVariantGroup.key)
        .sort((a, b) => getVariantSortValue(b, selectedGroupingOptions) - getVariantSortValue(a, selectedGroupingOptions))
    : []

  return (
    <div className="compact-query">
      {/* Hero */}
      <section className="query-search bg-[#f5f5f7] pt-16 pb-14 text-center">
        <div className="max-w-[980px] mx-auto px-5">
          <div className="query-decoration flex items-center justify-center gap-4 mb-6">
            {[Laptop, Smartphone, Watch, Tablet, Headphones].map((Icon, idx) => (
              <div key={idx} className="w-10 h-10 rounded-2xl bg-white border border-[rgba(0,0,0,0.06)] flex items-center justify-center shadow-sm">
                <Icon size={20} strokeWidth={1.8} className="text-[#6e6e73]" />
              </div>
            ))}
          </div>
          <h1 className="text-[48px] font-semibold text-[#1d1d1f] leading-tight tracking-tight mb-3">
            二手行情，一查就知
          </h1>
          <p className="query-decoration text-[19px] text-[#6e6e73] mb-8 font-light">
            查詢 Apple 二手參考行情與已確認成交
          </p>
          <div className="query-input flex gap-3 max-w-[560px] mx-auto mb-5">
            <input
              aria-label="搜尋產品型號"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="搜尋型號，例如 iPhone 16 Pro"
              className="flex-1 px-5 py-3.5 rounded-2xl border border-[rgba(0,0,0,0.1)] text-[15px] focus:outline-none focus:border-[#0071e3] bg-white shadow-sm text-[#1d1d1f] placeholder-[#6e6e73] transition-colors"
            />
          </div>
          <div className="query-categories flex gap-2 justify-center flex-wrap">
            {CATEGORIES.map(cat => {
              const Icon = CATEGORY_ICONS[cat]
              return (
                <button key={cat} aria-pressed={selectedCategory === cat} onClick={() => setSelectedCategory(cat)}
                  className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-medium transition-all duration-200 ${
                    selectedCategory === cat
                      ? 'bg-[#1d1d1f] text-white'
                      : 'bg-white text-[#6e6e73] hover:bg-[#e8e8ed] border border-[rgba(0,0,0,0.1)]'
                  }`}>
                  {Icon && <Icon size={13} strokeWidth={2} />}
                  {cat}
                </button>
              )
            })}
          </div>
          {selectedCategory === 'iPhone' && (
            <div className="query-grouping mt-4 flex justify-center">
              <div className="inline-flex rounded-full bg-white border border-[rgba(0,0,0,0.1)] p-1 shadow-sm">
                {[
                  { value: 'generation', label: '依世代' },
                  { value: 'model', label: '依機型' },
                ].map(option => (
                  <button
                    key={option.value}
                    onClick={() => setIphoneGrouping(option.value)}
                    className={`px-4 py-1.5 rounded-full text-[13px] font-medium transition-all ${
                      iphoneGrouping === option.value
                        ? 'bg-[#1d1d1f] text-white'
                        : 'text-[#6e6e73] hover:text-[#1d1d1f]'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="query-decoration grid grid-cols-2 gap-2 max-w-[560px] mx-auto mt-7 text-left">
            <div className="bg-white rounded-2xl p-3 border border-[rgba(0,0,0,0.06)]">
              <p className="text-[11px] text-[#6e6e73]">收錄產品</p>
              <p className="text-[20px] font-semibold text-[#1d1d1f]">{APPLE_PRODUCTS.length}</p>
            </div>
            <div className="bg-white rounded-2xl p-3 border border-[rgba(0,0,0,0.06)]">
              <p className="text-[11px] text-[#6e6e73]">資料來源</p>
              <p className="text-[20px] font-semibold text-[#1d1d1f]">社團</p>
            </div>
          </div>
        </div>
      </section>

      <div className="query-content max-w-[980px] mx-auto px-5 py-10">
        <div className="query-grid grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:hidden min-w-0">
              <label htmlFor="mobile-model" className="block mb-1 text-xs font-semibold text-[#6e6e73]">
                產品型號 <span className="font-normal">· {productEntries.length} 項</span>
              </label>
              <select id="mobile-model" className="query-select" disabled={!productEntries.length}
                value={productEntries.find(entry => isEntrySelected(entry, selectedProduct))?.key ?? ''}
                onChange={e => {
                  const entry = productEntries.find(item => item.key === e.target.value)
                  if (entry) selectProduct(entry.type === 'product' ? entry.product : entry.variants[0])
                }}>
                {!productEntries.length && <option value="">找不到相關產品</option>}
                {productEntries.map(entry => <option key={entry.key} value={entry.key}>
                  {entry.type === 'product' ? entry.product.name : entry.name}
                </option>)}
              </select>
            </div>
          {/* Product list */}
          <div className="query-product-list col-span-1 space-y-1.5 max-h-[40vh] lg:max-h-[72vh] overflow-y-auto pr-1">
            {filtered.length === 0 && (
              <p className="text-[13px] text-[#6e6e73] text-center py-8">找不到相關產品</p>
            )}
            {productEntries.map(entry => (
              (() => {
                const product = entry.type === 'product' ? entry.product : entry.variants[0]
                const primaryPrice = getPrimaryMarketPrice(product)
                const priceWidth = Math.max(8, Math.round((primaryPrice / maxCategoryPrice) * 100))
                const active = isEntrySelected(entry, selectedProduct)
                const title = entry.type === 'product' ? product.name : entry.name
                const subtitle = entry.type === 'product'
                  ? isLowLiquidityIphone(product, product.marketAvg[product.storages[0]])
                    ? `低流動性 ${formatMarketValue(product, product.marketAvg[product.storages[0]])}`
                    : `參考估價 $${product.marketAvg[product.storages[0]]?.toLocaleString()}+`
                  : primaryPrice == null ? `${entry.variants.length} 個型號` : isLowLiquidityIphone(product, primaryPrice)
                    ? `${entry.variants.length} 個型號，低流動性 ${formatMarketValue(product, primaryPrice)}`
                    : `${getVariantLabel(product, selectedGroupingOptions)} · 參考行情 $${primaryPrice.toLocaleString()}`
                return (
              <button key={entry.key} onClick={() => selectProduct(product)}
                className={`w-full text-left px-4 py-3.5 rounded-2xl text-sm transition-all duration-200 ${
                  active
                    ? 'bg-[#1d1d1f] text-white shadow-md'
                    : 'bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#e8e8ed]'
                }`}>
                <div className="font-medium text-[14px]">{title}</div>
                <div className={`text-[12px] mt-0.5 ${active ? 'text-[#a1a1a6]' : 'text-[#6e6e73]'}`}>
                  {subtitle}
                </div>
                <div className={`h-1 rounded-full mt-2 overflow-hidden ${active ? 'bg-white/15' : 'bg-white'}`}>
                  <div
                    className={`h-full rounded-full ${active ? 'bg-[#0071e3]' : 'bg-[#d2d2d7]'}`}
                    style={{ width: `${priceWidth}%` }}
                  />
                </div>
              </button>
                )
              })()
            ))}
          </div>

          {/* Detail panel */}
          <div id="product-detail" className="query-detail col-span-2">
            {!selectedProduct ? (
              <div className="flex flex-col items-center justify-center h-64 text-[#6e6e73] text-[15px] gap-3">
                <div className="text-4xl opacity-20">⌕</div>
                <p>選擇左側產品查看行情</p>
              </div>
            ) : (
              <div className="query-sections space-y-5">
                <div className="query-product-heading bg-[#f5f5f7] rounded-[28px] p-5 border border-[rgba(0,0,0,0.05)] flex items-start gap-4">
                  <div className="w-16 h-16 rounded-3xl bg-white border border-[rgba(0,0,0,0.06)] flex items-center justify-center shadow-sm shrink-0">
                    <ProductCategoryIcon category={selectedProduct.category} size={30} strokeWidth={1.7} className="text-[#1d1d1f]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-white text-[#6e6e73] border border-[rgba(0,0,0,0.06)]">{selectedProduct.category}</span>
                      {monthsOld != null && <span className="text-[11px] px-2 py-0.5 rounded-full bg-white text-[#6e6e73] border border-[rgba(0,0,0,0.06)]">上市 {monthsOld} 個月</span>}
                    </div>
                    <h2 className="text-[28px] font-semibold text-[#1d1d1f] tracking-tight">{selectedProduct.name}</h2>
                    <p className="query-decoration text-[13px] text-[#6e6e73] mt-1">{evidenceLabel} · 原廠參考售價</p>
                  </div>
                </div>

                {selectedGroupVariants.length > 1 && (
                  <div>
                    {selectedVariantGroup?.kind === 'ipad-air' && (
                      <p className="text-[11px] font-semibold text-[#6e6e73] mb-2">晶片／世代</p>
                    )}
                    <div className="query-spec-controls flex gap-2 flex-wrap">
                      {selectedGroupVariants.map(product => (
                        <button
                          key={product.id}
                          onClick={() => selectProduct(product)}
                          className={`px-4 py-1.5 rounded-full text-[13px] font-medium border transition-all duration-200 ${
                            selectedProduct?.id === product.id
                              ? 'border-[#1d1d1f] bg-[#1d1d1f] text-white'
                              : 'border-[rgba(0,0,0,0.15)] text-[#1d1d1f] hover:border-[#1d1d1f]'
                          }`}
                        >
                          {getVariantLabel(product, selectedGroupingOptions)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {macConfig && macEstimate ? (
                  <div className="query-mac border border-[rgba(0,0,0,0.08)] rounded-2xl p-5 bg-white space-y-5">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-[11px] font-semibold text-[#6e6e73] uppercase tracking-wider">Mac 規格估算</p>
                        <h3 className="text-[18px] font-semibold text-[#1d1d1f] mt-1">基準規格：{macConfig.baseMarketLabel}</h3>
                        {selectedProduct.referenceStatus === 'new_product_estimate' && (
                          <p className="text-[12px] text-[#6e6e73] mt-1">已核對基準規格；高配組合尚未提供估價。</p>
                        )}
                      </div>
                      <span className="shrink-0 px-3 py-1 rounded-full bg-[#fff7e6] text-[#b36b00] text-[11px] font-semibold border border-[#ffe0a3]">估算</span>
                    </div>

                    <div className="query-mac-controls grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {macConfig.groups.map(group => (
                        <div key={group.key}>
                          <label htmlFor={`mobile-mac-${group.key}`} className="block text-[11px] font-semibold text-[#6e6e73] mb-2">{group.label}</label>
                          <select id={`mobile-mac-${group.key}`} className="query-select lg:hidden"
                            value={normalizedMacSpec?.[group.key]} onChange={e => changeMacSpec(group.key, e.target.value)}>
                            {group.options.map(option => <option key={option.value} value={option.value}
                              disabled={isMacOptionDisabled(macConfig, normalizedMacSpec, group.key, option.value)}>{option.label}</option>)}
                          </select>
                          <div className="query-mac-buttons flex flex-wrap gap-2">
                            {group.options.map(option => {
                              const disabled = isMacOptionDisabled(macConfig, normalizedMacSpec, group.key, option.value)
                              const active = normalizedMacSpec?.[group.key] === option.value
                              return (
                                <button
                                  key={option.value}
                                  onClick={() => !disabled && changeMacSpec(group.key, option.value)}
                                  disabled={disabled}
                                  className={`px-3 py-1.5 rounded-full text-[12px] font-medium border transition-all ${
                                    active
                                      ? 'border-[#1d1d1f] bg-[#1d1d1f] text-white'
                                      : disabled
                                        ? 'border-[#e5e5ea] bg-[#f5f5f7] text-[#b0b0b5] cursor-not-allowed'
                                        : 'border-[rgba(0,0,0,0.15)] text-[#1d1d1f] hover:border-[#1d1d1f]'
                                  }`}
                                >
                                  {option.label}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      ))}
                    </div>

                    {getMacRuleMessages(macConfig, normalizedMacSpec).length > 0 && (
                      <div className="rounded-xl bg-[#f5f5f7] px-3 py-2">
                        {getMacRuleMessages(macConfig, normalizedMacSpec).map(message => (
                          <p key={message} className="text-[12px] text-[#6e6e73]">{message}</p>
                        ))}
                      </div>
                    )}

                    <div className="query-mac-summary grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl bg-[#f5f5f7] p-3">
                        <p className="text-[11px] text-[#6e6e73]">基準行情</p>
                        <p className="text-[18px] font-semibold text-[#1d1d1f]">{formatMoney(macEstimate.baseMarket)}</p>
                      </div>
                      <div className="rounded-xl bg-[#f5f5f7] p-3">
                        <p className="text-[11px] text-[#6e6e73]">規格加值</p>
                        <p className="text-[18px] font-semibold text-[#1d1d1f]">+{macEstimate.marketAddOn.toLocaleString()}</p>
                      </div>
                      <div className="rounded-xl bg-[#e8f5e9] p-3">
                        <p className="text-[11px] text-[#2e7d32]">估算行情</p>
                        <p className="text-[18px] font-semibold text-[#1d1d1f]">{formatMoney(macEstimate.estimatedMarket)}</p>
                      </div>
                    </div>

                    {macEstimate.rows.length > 0 && (
                      <div className="divide-y divide-[rgba(0,0,0,0.06)]">
                        {macEstimate.rows.map(row => (
                          <div key={`${row.key}-${row.label}`} className="flex items-center justify-between py-2 text-[13px]">
                            <span className="text-[#6e6e73]">{row.label}</span>
                            <span className="font-semibold text-[#1d1d1f]">+{row.market.toLocaleString()}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {macEstimate.capped && (
                      <p className="text-[12px] text-[#b36b00]">估算值已被新品參考防線壓低，二手價不應貼近全新品。</p>
                    )}
                  </div>
                ) : (
                  <div className="query-spec-controls flex gap-2 flex-wrap">
                    {selectedProduct.storages.map(s => (
                      <button key={s} onClick={() => changeStorage(s)}
                        className={`px-4 py-1.5 rounded-full text-[13px] font-medium border transition-all duration-200 ${
                          selectedStorage === s
                            ? 'border-[#1d1d1f] bg-[#1d1d1f] text-white'
                            : 'border-[rgba(0,0,0,0.15)] text-[#1d1d1f] hover:border-[#1d1d1f]'
                        }`}>
                        {s}
                      </button>
                    ))}
                  </div>
                )}

                {/* KPI cards */}
                <div className={`query-prices grid grid-cols-1 gap-3 ${lowLiquidityIphone || discount > 0 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                  <div className="bg-[#f5f5f7] rounded-2xl p-4">
                    <div className="text-[11px] text-[#6e6e73] mb-1 font-medium flex items-center gap-1">
                      {lowLiquidityIphone ? '低流動性區間' : `${evidenceLabel}${isLiveMarketPrice ? `（${liveAvg.count} 個來源）` : ''}`}
                      {!isLiveMarketPrice && !lowLiquidityIphone && !macEstimate && (
                        <details className="relative">
                          <summary aria-label="價格資料依據" title="價格資料依據" className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                            <Info size={14} aria-hidden="true" />
                          </summary>
                          <span className="query-price-evidence absolute left-0 top-5 z-20 block w-[220px] max-w-[calc(100vw-64px)] rounded-md border border-[#d2d2d7] bg-white p-3 text-[12px] font-normal leading-relaxed shadow-sm">
                            依規格與市場資料估算，非已確認成交中位數。
                          </span>
                        </details>
                      )}
                    </div>
                    {avgLoading
                      ? <p className="text-[18px] font-semibold text-[#6e6e73] tracking-tight">載入中…</p>
                      : <p className="text-[22px] font-semibold text-[#1d1d1f] tracking-tight">
                          {formatMarketValue(selectedProduct, displayAvgValue)}
                        </p>
                    }
                    {!avgLoading && lowLiquidityIphone && (
                      <p className="text-[10px] text-[#6e6e73] mt-1">不再用精準均價，外觀與電池影響較大</p>
                    )}
                    {selectedProduct.specLabel && <p className="text-[10px] text-[#6e6e73] mt-1">{selectedProduct.specLabel}</p>}
                    {isLiveMarketPrice && liveAvg.reportCount > 0 && (
                      <p className="text-[10px] text-[#248a3d] mt-1">成交 {liveAvg.reportCount} 筆 · 刊登 {liveAvg.listingCount} 筆，分開採計</p>
                    )}
                    {isLiveMarketPrice && <p className="text-[10px] text-[#6e6e73] mt-1">批次日期 {new Date(liveAvg.publicationAt).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })} · 正常無拆修</p>}
                    {!avgLoading && liveAvg?.coolingCount > 0 && <p className="text-[10px] text-[#b36b00] mt-1">{liveAvg.coolingCount} 筆已審核資料等待發布批次</p>}
                    {!avgLoading && liveAvg === false && <p className="text-[10px] text-[#b36b00] mt-1">市場資料讀取失敗，暫用模型估價</p>}
                  </div>
                  {(lowLiquidityIphone || discount > 0) && <div className="bg-[#e3f2fd] rounded-2xl p-4">
                    <p className="text-[11px] text-[#6e6e73] mb-1 font-medium">{lowLiquidityIphone ? '市場狀態' : '參考折扣'}</p>
                    <p className="text-[22px] font-semibold text-[#0071e3] tracking-tight">{lowLiquidityIphone ? '低流動性' : discount != null ? `${discount}% off` : '—'}</p>
                  </div>}
                  <a href="https://www.apple.com/tw/trade-in/" target="_blank" rel="noreferrer"
                    className="bg-[#fce4ec] rounded-2xl p-4 flex flex-col justify-between hover:opacity-80 transition-opacity">
                    <div>
                      <p className="text-[11px] text-[#6e6e73] mb-1 font-medium">官方回收估價</p>
                      <p className="text-[18px] font-semibold text-[#ff3b30] tracking-tight leading-snug">前往 Apple<br />查詢回收資格 →</p>
                    </div>
                    <p className="text-[10px] text-[#ff3b30] mt-2 opacity-70">適用型號與估價以 Apple 為準</p>
                  </a>
                </div>

                {lowLiquidityIphone && lowLiquidityRange && (
                  <div className="border border-[#ffe0a3] rounded-2xl p-5 bg-[#fffaf0]">
                    <p className="text-[11px] font-semibold text-[#b36b00] uppercase tracking-wider">低流動性提醒</p>
                    <p className="text-[14px] text-[#1d1d1f] leading-relaxed mt-2">
                      這台手機行情低於 $3,000，市場通常不再適合用精準均價判斷。參考區間約 ${lowLiquidityRange.low.toLocaleString()} - ${lowLiquidityRange.high.toLocaleString()}；能賣就賣，外觀好、電池健康度高、功能正常才有溢價。
                    </p>
                  </div>
                )}

                {/* Charts */}
                <button type="button" className="query-chart-toggle lg:hidden" aria-expanded={showMobileCharts}
                  aria-controls="query-charts" onClick={() => setShowMobileCharts(open => !open)}>
                  <TrendingDown size={16} aria-hidden="true" />
                  折舊曲線與規格價差
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
                <div id="query-charts" data-mobile-open={showMobileCharts} className="query-charts grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="border border-[rgba(0,0,0,0.08)] rounded-2xl p-5 bg-white">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <p className="text-[11px] font-semibold text-[#6e6e73] uppercase tracking-wider">{showReportedTrend ? '成交歷史中位數' : showHistoricalAskingTrend ? '歷史開價中位數' : '上市至今折舊曲線'}</p>
                        {showReportedTrend && <p className="text-[13px] text-[#6e6e73] mt-1">依回報日期整理，非連續每日報價</p>}
                        {showHistoricalAskingTrend && <p className="text-[13px] text-[#6e6e73] mt-1">社團開價樣本 n={historicalAsking.n.toLocaleString()}，非成交價</p>}
                      </div>
                      <TrendingDown size={18} className="text-[#ff3b30]" />
                    </div>
                    {(hasReportedTrend || hasHistoricalAskingTrend) && (
                      <div className="flex flex-wrap gap-1 mb-3" role="group" aria-label="價格圖表">
                        {[['depreciation', '折舊曲線'],
                          ...(hasHistoricalAskingTrend ? [['asking', '歷史開價']] : []),
                          ...(hasReportedTrend ? [['sales', '成交歷史']] : [])].map(([view, label]) => (
                          <button key={view} type="button" aria-pressed={trendView === view}
                            onClick={() => setTrendView(view)}
                            className={`px-3 py-1 rounded-md text-xs ${trendView === view ? 'bg-[#1d1d1f] text-white' : 'bg-[#f5f5f7] text-[#1d1d1f]'}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    {depreciationTrend.length ? <div className="h-48">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={depreciationTrend} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} tickFormatter={v => `$${Math.round(v / 1000)}k`} width={42} />
                          <Tooltip formatter={v => [formatMoney(v), showReportedTrend ? '成交中位數' : showHistoricalAskingTrend ? '開價中位數' : '折舊試算']} contentStyle={{ borderRadius: 12, border: '1px solid rgba(0,0,0,0.08)', fontSize: 12 }} />
                          <Line type="monotone" dataKey="price" stroke="#ff3b30" strokeWidth={2.5} dot={{ r: 3, fill: '#ff3b30' }} activeDot={{ r: 5 }} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div> : <p className="h-48 grid place-items-center text-sm text-[#6e6e73]">缺少上市資料</p>}
                  </div>

                  <div className="border border-[rgba(0,0,0,0.08)] rounded-2xl p-5 bg-white">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <p className="text-[11px] font-semibold text-[#6e6e73] uppercase tracking-wider">{selectedProduct.storages.length > 1 ? '規格價差' : '價格比較'}</p>
                        <p className="text-[13px] text-[#6e6e73] mt-1">原廠價 vs 參考價；僅選中規格採即時資料</p>
                      </div>
                      <Activity size={18} className="text-[#0071e3]" />
                    </div>
                    <div className="h-48">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={storageBars} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                          <XAxis dataKey="storage" tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} tickFormatter={v => `$${Math.round(v / 1000)}k`} width={42} />
                          <Tooltip formatter={(v, name) => name === '行情' && lowLiquidityIphone ? formatMarketValue(selectedProduct, v) : formatMoney(v)} contentStyle={{ borderRadius: 12, border: '1px solid rgba(0,0,0,0.08)', fontSize: 12 }} />
                          <Bar dataKey="retail" name="原廠" fill="#d2d2d7" radius={[6, 6, 0, 0]} />
                          <Bar dataKey="market" name="行情" fill="#0071e3" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>

                {priceBand && (
                  <div className="query-price-band border border-[rgba(0,0,0,0.08)] rounded-2xl p-5 bg-white">
                    <div className="flex items-center justify-between mb-5">
                      <div>
                        <p className="text-[11px] font-semibold text-[#6e6e73] uppercase tracking-wider">{priceBand.observed ? `${evidenceLabel}樣本區間（P10–P90）` : '議價試算區間'}</p>
                        {priceBand.observed && <p className="text-[13px] text-[#6e6e73] mt-1">
                          來自正常無拆修樣本；不代表所有機況
                        </p>}
                      </div>
                      <CircleDollarSign size={18} className="text-[#34c759]" />
                    </div>
                    <div className="relative h-3 rounded-full bg-[#f5f5f7] overflow-hidden">
                      <div className="absolute inset-y-0 left-[18%] right-[18%] bg-[#e8f5e9]" />
                      <div className="absolute inset-y-0 left-1/2 w-1 -translate-x-1/2 bg-[#34c759] rounded-full" />
                    </div>
                    <div className="grid grid-cols-3 gap-3 mt-4">
                      <div>
                        <p className="text-[11px] text-[#6e6e73]">{priceBand.observed ? '樣本低位' : '機況差'}</p>
                        <p className="text-[15px] font-semibold text-[#34c759]">{formatMoney(priceBand.low)}</p>
                      </div>
                      <div className="text-center">
                        <p className="text-[11px] text-[#6e6e73]">{priceBand.observed ? '中位數' : '參考估價'}</p>
                        <p className="text-[15px] font-semibold text-[#1d1d1f]">{formatMoney(priceBand.target)}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-[11px] text-[#6e6e73]">{priceBand.observed ? '樣本高位' : '機況佳'}</p>
                        <p className="text-[15px] font-semibold text-[#ff9500]">{formatMoney(priceBand.high)}</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* 原廠開賣資訊 */}
                {selectedProduct.launchDate && (
                  <div className="query-launch bg-[#f5f5f7] rounded-2xl p-5">
                    <p className="text-[11px] font-semibold text-[#6e6e73] mb-4 uppercase tracking-wider">原廠開賣資訊</p>
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <p className="text-[11px] text-[#6e6e73] mb-1">開賣日期</p>
                        <p className="font-semibold text-[#1d1d1f] text-[14px]">{selectedProduct.launchDate}</p>
                        <p className="text-[11px] text-[#6e6e73] mt-0.5">
                          {Math.floor((new Date() - new Date(selectedProduct.launchDate)) / (1000*60*60*24*30))} 個月前
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#6e6e73] mb-1">官方參考價</p>
                        <p className="font-semibold text-[#1d1d1f] text-[14px]">
                          {formatMoney(displayRetail)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-[#6e6e73] mb-1">目前折舊</p>
                        {lowLiquidityIphone ? (
                          <div>
                            <p className="font-semibold text-[#ff9500] text-[14px]">低流動性</p>
                            <p className="text-[11px] text-[#ff9500]">不適用精準折舊</p>
                          </div>
                        ) : (() => {
                          const launch = getLaunchPrice(selectedProduct, selectedStorage)
                          const launchWithAddOns = macEstimate?.estimatedRetail ?? launch
                          const current = displayAvgValue ?? selectedProduct.marketAvg[selectedStorage]
                          const drop = launchWithAddOns - current
                          const dropPct = Math.round((drop / launchWithAddOns) * 100)
                          return (
                            <div>
                              <p className="font-semibold text-[#ff3b30] text-[14px]">-${drop.toLocaleString()}</p>
                              <p className="text-[11px] text-[#ff3b30]">跌了 {dropPct}%</p>
                            </div>
                          )
                        })()}
                      </div>
                    </div>
                  </div>
                )}

                {/* 可選顏色 */}
                <div className="query-colors">
                  <p className="text-[11px] font-semibold text-[#6e6e73] mb-3 uppercase tracking-wider">可選顏色</p>
                  <div className="flex flex-wrap gap-2">
                    {selectedProduct.colors.map(color => (
                      <span key={color} className="px-3 py-1.5 bg-[#f5f5f7] rounded-full text-[13px] text-[#1d1d1f] border border-[rgba(0,0,0,0.06)]">{color}</span>
                    ))}
                  </div>
                </div>

              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
