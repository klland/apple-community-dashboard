export const QUOTE_MAX_AGE_DAYS = 14
const DAY = 86400000

export const PROVIDERS = {
  apple: { name: 'Apple Trade In', origin: 'https://www.apple.com' },
  miko: { name: 'miko 米可', origin: 'https://www.miko3c.com' },
  jyes: { name: '傑昇通信', origin: 'https://www.jyes.com.tw' },
  pk3c: { name: '品光數位', origin: 'https://www.pk3c.com.tw' },
}

const TYPE_RULES = {
  trade_in_max: { providers: ['apple'], scopes: ['model', 'family'] },
  cash_buyback_max: { providers: ['miko'], scopes: ['variant'] },
  cash_buyback_quote: { providers: ['jyes'], scopes: ['variant'] },
  cash_buyback_range: { providers: ['pk3c'], scopes: ['variant'] },
}

export function validateQuote(row) {
  try {
    const provider = PROVIDERS[row.provider]
    const rule = TYPE_RULES[row.kind]
    const url = new URL(row.url)
    return Boolean(provider && rule?.providers.includes(row.provider) &&
      rule.scopes.includes(row.scope) && url.origin === provider.origin && !url.username && !url.password &&
      row.currency === 'TWD' && typeof row.key === 'string' && row.key.length > 0 &&
      (row.scope === 'variant' ? /^\d+[GT]$/.test(row.variant) : row.variant === null) &&
      Number.isSafeInteger(row.low) && Number.isSafeInteger(row.high) &&
      row.low > 0 && row.high >= row.low && row.high < 200000 &&
      (row.kind === 'cash_buyback_range' || row.high === row.low) &&
      /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(row.observedAt) &&
      Number.isFinite(Date.parse(row.observedAt)) &&
      (row.sourceUpdatedAt == null || (Number.isFinite(Date.parse(row.sourceUpdatedAt)) &&
        Date.parse(row.sourceUpdatedAt) <= Date.parse(row.observedAt))))
  } catch {
    return false
  }
}

export function quoteKey(row) {
  return JSON.stringify([row.provider, row.kind, row.scope, row.key, row.variant])
}

function matchFamily(row, product) {
  const name = product.name || ''
  if (product.category === 'Apple Watch') {
    const base = name.replace(/\s*[（(].*$/, '')
    return base === row.key || (row.key === 'Apple Watch SE (第 3 代)' && /apple-watch-se-?3$/i.test(product.id))
  }
  return ['iPad', 'MacBook', 'Mac'].includes(product.category) && (row.key === 'iPad'
    ? /^iPad(?! (?:Mini|Air|Pro)\b)/i.test(name)
    : name.toLowerCase().startsWith(row.key.toLowerCase() + ' ') || name.toLowerCase() === row.key.toLowerCase())
}

export function groupPublicQuotes(rows, matchRow, now = Date.now()) {
  if (!Number.isFinite(now)) return { active: [], outdated: [] }
  const matches = new Map()
  for (const row of rows) {
    if (!validateQuote(row)) continue
    const at = Date.parse(row.observedAt)
    if (!matchRow(row) || at > now) continue
    const key = quoteKey(row)
    if (!matches.has(key) || at > Date.parse(matches.get(key).observedAt)) matches.set(key, row)
  }
  const active = []
  const outdated = []
  for (const row of matches.values()) {
    const bucket = now - Date.parse(row.sourceUpdatedAt ?? row.observedAt) <= QUOTE_MAX_AGE_DAYS * DAY ? active : outdated
    bucket.push(row)
  }
  return { active, outdated }
}

export function selectPublicQuotes(rows, product, storage, now = Date.now()) {
  return groupPublicQuotes(rows, row => Boolean(product) && (row.scope === 'family' ? matchFamily(row, product)
    : product.id === row.key && (row.scope === 'model' || row.variant === storage)), now)
}

export function quoteModelName(row) {
  if (!row.key.startsWith('iphone-')) return row.key
  return 'iPhone ' + row.key.slice(7).split('-').map(part => {
    if (['se', 'x', 'xs', 'xr'].includes(part)) return part.toUpperCase()
    if (['pro', 'max', 'plus', 'mini', 'duo', 'air'].includes(part)) return part[0].toUpperCase() + part.slice(1)
    return part
  }).join(' ')
}
