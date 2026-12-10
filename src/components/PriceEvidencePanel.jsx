import { useState } from 'react'
import { Database, ExternalLink } from 'lucide-react'
import jyesLinks from '../data/publicQuoteLinks.json'
import { MIN_MARKET_SAMPLES } from '../lib/marketEvidence'
import { PROVIDERS, QUOTE_MAX_AGE_DAYS, groupPublicQuotes, quoteKey, quoteModelName, selectPublicQuotes } from '../lib/publicQuotes'

const files = import.meta.glob(['../data/publicPriceSnapshot.json', '../data/publicPriceSnapshot.example.json'],
  { eager: true, import: 'default' })
const snapshot = files['../data/publicPriceSnapshot.json'] ?? files['../data/publicPriceSnapshot.example.json']

const MONEY = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 })
const DATE = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
const INFO = {
  trade_in_max: '原廠折抵上限，非現金回收；實際依 Apple 檢測。',
  cash_buyback_range: '台灣公司貨、原廠保固外；依機況與配件調整。',
  cash_buyback_max: '店家公布的最高回收估價，需符合機況、保固等條件。',
  cash_buyback_quote: '官網所列回收報價；最終依門市驗機。',
}

function PublicQuote({ row, stale = false, showModel = false }) {
  const format = n => `NT$${MONEY.format(n)}`
  return (
    <li className="rounded-xl border border-[#e3e5e8] bg-[#f9fafb] p-4 min-w-0">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold text-[#1d1d1f]">{PROVIDERS[row.provider].name}</p>
        <a href={row.url} aria-label={`查看 ${PROVIDERS[row.provider].name} 原始報價`} target="_blank" rel="noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-[#005dab] hover:underline">來源 <ExternalLink size={13} aria-hidden="true" /></a>
      </div>
      {showModel && <p className="mt-1 text-sm text-[#414c5b]">{quoteModelName(row)}{row.variant ? ` · ${row.variant}` : ''}</p>}
      {stale ? <p className="mt-2 text-sm font-semibold text-[#815300]">快照已過期，請到來源確認</p> :
        <p className="mt-2 text-lg font-semibold tabular-nums text-[#1d1d1f]">
          {row.kind.endsWith('_max') ? '最高 ' : ''}{format(row.low)}{row.high !== row.low ? `–${format(row.high)}` : ''}
        </p>}
      <p className="mt-1 text-sm text-[#535a64]">{row.scope === 'family' ? `${row.key} 系列參考，非本規格報價。` :
        row.scope === 'model' ? '同機型參考，未分容量。' : `${row.variant} · 同機型、同容量。`}</p>
      <p className="mt-2 text-xs leading-relaxed text-[#535a64]">{INFO[row.kind]}<br />查核 {DATE.format(new Date(row.observedAt))}（台灣時間）
        {row.sourceUpdatedAt && <> · 來源更新 {DATE.format(new Date(row.sourceUpdatedAt))}</>}</p>
    </li>
  )
}

function QuoteDirectory() {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(12)
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const { active, outdated } = groupPublicQuotes(snapshot.rows, row => {
    const haystack = [quoteModelName(row), row.key, row.variant, row.variant?.replace(/([GT])$/, '$1B'), PROVIDERS[row.provider].name]
      .filter(Boolean).join(' ').toLowerCase()
    return tokens.every(word => haystack.includes(word))
  })
  const rows = [...active.map(row => ({ row, stale: false })), ...outdated.map(row => ({ row, stale: true }))]
  return (
    <details className="mt-4 rounded-xl border border-[#dce5ed] px-3 py-2.5">
      <summary className="cursor-pointer text-sm font-semibold text-[#005dab]">查全部公開報價（含舊機）</summary>
      <label htmlFor="public-quote-search" className="mt-3 block text-sm font-semibold">搜尋機型、容量或來源</label>
      <input id="public-quote-search" type="search" placeholder="例如 iPhone 13 128GB" value={query}
        onChange={e => { setQuery(e.target.value); setLimit(12) }}
        className="mt-2 w-full rounded-lg border border-[#aab8c4] px-3 py-2 text-sm" />
      <p role="status" className="mt-2 text-sm text-[#535a64]">可查報價 {active.length} 筆 · 已過期 {outdated.length} 筆</p>
      {rows.length > 0 && <ul className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {rows.slice(0, limit).map(({row, stale}) => <PublicQuote key={quoteKey(row)} row={row} stale={stale} showModel />)}
      </ul>}
      {rows.length > limit && <button type="button" className="mt-3 rounded-lg bg-[#e8f2fa] px-3 py-2 text-sm font-semibold text-[#005dab]"
        onClick={() => setLimit(n => n + 12)}>顯示更多報價</button>}
    </details>
  )
}

function QuoteSourceLinks({product}) {
  const items = [
    ['Apple Trade In', 'https://www.apple.com/tw/shop/trade-in', '原廠折抵'],
    ...(product.category === 'iPhone' ? [
      ['傑昇通信', jyesLinks[product.id] || 'https://www.jyes.com.tw/recycle.php?act=list&cid=1',
        jyesLinks[product.id] ? '本機型收購報價' : 'iPhone 回收價目表'],
      ['品光數位', 'https://www.pk3c.com.tw/acquisitionitem/usedphone/', '手機收購區間'],
      ['miko 米可', 'https://www.miko3c.com/recycle/High-Price-Purchase/apple/iPhone16/', '舊機回收頁，可切換系列'],
    ] : [])
  ]
  return <div className="mt-3">
    <p className="mb-2 text-sm text-[#535a64]">下列來源提供原始折抵或收購價格，驗機金額以各通路為準。</p>
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="原始報價連結">
      {items.map(([name, url, note]) => <li key={name}>
        <a href={url} target="_blank" rel="noreferrer"
          className="flex items-center justify-between gap-2 rounded-xl border border-[#dce5ed] px-3 py-2.5 text-sm text-[#005dab] hover:bg-[#f1f6fa] focus-visible:outline focus-visible:outline-2">
          <span><strong>{name}</strong> · {note}</span><ExternalLink className="shrink-0" size={15} aria-hidden="true" />
        </a>
      </li>)}
    </ul>
  </div>
}

export default function PriceEvidencePanel({ product, storage, evidence, loading, specAdjusted }) {
  const { active, outdated } = selectPublicQuotes(snapshot.rows, product, storage)
  const base = evidence && typeof evidence === 'object' ? evidence : null
  const labels = loading ? '樣本查詢中' : evidence === false ? '樣本暫時無法讀取' : specAdjusted ? '下列樣本僅對應基礎規格' : '最近發布批次的有效樣本'
  return (
    <section aria-labelledby="quote-evidence-heading" className="rounded-2xl border border-[#dce5ed] bg-white p-4 sm:p-5">
      <p className="flex items-center gap-2 text-sm font-semibold text-[#005dab]"><Database size={16} aria-hidden="true" /> 資料依據</p>
      <h2 id="quote-evidence-heading" className="mt-1 text-xl font-semibold text-[#1d1d1f]">成交、刊登與公開報價</h2>
      <div className="mt-3 grid grid-cols-2 gap-2" aria-live="polite">
        {[['已審核成交', base?.reportCount], ['已審核刊登', base?.listingCount]].map(([label, count]) => (
          <div key={label} className="rounded-xl bg-[#f1f6fa] p-3">
            <p className="text-sm text-[#414c5b]">{label}</p>
            <p className="mt-1 text-lg font-semibold text-[#1d1d1f]">{count == null ? '—' : `${count} 筆`}</p>
          </div>
        ))}
      </div>
      <p className="mt-2 text-sm text-[#535a64]">{labels}。成交與刊登分開計算，各自滿 {MIN_MARKET_SAMPLES} 筆獨立樣本才顯示行情。</p>
      <div className="mt-4 border-t border-[#e3e5e8] pt-4">
        <h3 className="text-base font-semibold text-[#1d1d1f]">台灣公開報價</h3>
        <p className="mt-1 text-sm text-[#535a64]">報價和折抵不是成交價，不納入成交統計或歷史曲線。{snapshot.rows.length > 0 && `超過 ${QUOTE_MAX_AGE_DAYS} 天不顯示金額；有來源更新日時從該日算起。`}</p>
        {active.length + outdated.length > 0 ?
          <ul className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {active.map(row => <PublicQuote key={quoteKey(row)} row={row} />)}
            {outdated.map(row => <PublicQuote key={quoteKey(row)} row={row} stale />)}
          </ul> :
          <p className="mt-3 rounded-xl bg-[#f5f5f7] p-3 text-sm text-[#535a64]">本站未收錄這個規格的公開報價，請用下方連結到原站查詢。</p>}
        <QuoteSourceLinks product={product} />
        {snapshot.rows.length > 0 && <QuoteDirectory />}
      </div>
    </section>
  )
}
