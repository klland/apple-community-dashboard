// Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/import-historical-listings.mjs <cleaned.csv>
// CSV has no titles, links, seller names, or contact details.
// Never commit the service-role key or put it in .env.local.
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
const [, , csvPath] = process.argv
const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!csvPath || !url || !serviceKey) {
  console.error('Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/import-historical-listings.mjs <cleaned.csv>')
  process.exit(1)
}
function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = '' }
    else if (ch !== '\r') field += ch
  }
  if (field || row.length) { row.push(field); rows.push(row) }
  const [header, ...body] = rows
  return body.filter(r => r.length > 1).map(r => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}
const records = parseCsv(readFileSync(csvPath, 'utf8')).map(r => ({
  row_key: r.row_key, dedupe_key: r.dedupe_key, listed_on: r.listed_on || null,
  source: r.source, category: r.category, product_id: r.product_id || null,
  model: r.model, spec: r.spec || null, battery: r.battery || null,
  price_twd: r.price_twd === '' ? null : Number(r.price_twd),
  currency: r.currency || 'TWD', listing_type: r.listing_type || null,
  included_in_asking_summary: r.included_in_asking_summary === 'true',
  exclusion_reason: r.exclusion_reason || '',
}))
console.log(`Parsed ${records.length} rows; included: ${records.filter(r => r.included_in_asking_summary).length}`)
const supabase = createClient(url, serviceKey, { auth: { persistSession: false } })
let done = 0
for (let i = 0; i < records.length; i += 500) {
  const { error } = await supabase.from('historical_listings').upsert(records.slice(i, i + 500), { onConflict: 'row_key' })
  if (error) { console.error('Import failed at row', i, error.message); process.exit(1) }
  done += Math.min(500, records.length - i); console.log(`Imported ${done}/${records.length}`)
}
const { data, error } = await supabase.rpc('get_historical_listings_count')
if (error) { console.error('Count check failed:', error.message); process.exit(1) }
console.log('Database count:', data)
