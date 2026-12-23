// 每週價格更新一鍵流程（給 Codex/ChatGPT 在 Mac 上跑，低 token 設計）
// 用法見 docs/weekly-price-runbook.md。不要改算法；算法在 monthly-price-update.mjs。
//   node scripts/weekly-price.mjs prepare [--no-pull]
//   node scripts/weekly-price.mjs apply --confirm=<prepare 輸出的確認碼> [--no-push] [--no-deploy]
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const args = process.argv.slice(2)
const mode = args[0]
const has = f => args.includes(f)
const opt = n => (args.find(a => a.startsWith(`--${n}=`)) || '').split('=')[1]

function run(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', stdio: opts.capture ? 'pipe' : 'inherit', ...opts })
}
function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(path.join(root, p), 'utf8')) } catch { return fallback }
}
function latestProposal() {
  const dir = path.join(root, 'data/monthly-price-changelog')
  if (!fs.existsSync(dir)) return null
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.proposal.json'))
    .map(f => ({ f, m: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.m - a.m)
  return files.length ? path.join(dir, files[0].f) : null
}
const confirmCode = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8)

function prepare() {
  if (!has('--no-pull')) run('git', ['pull', '--ff-only'])
  const before = latestProposal()
  const beforeM = before ? fs.statSync(before).mtimeMs : 0
  run('node', ['scripts/monthly-price-update.mjs'], { capture: true })
  const file = latestProposal()
  if (!file || fs.statSync(file).mtimeMs <= beforeM) {
    console.log('PREPARE_FAIL 試算未產生新 proposal（可能本週已跑過同週 guard）。不要重跑，回報此行。')
    process.exit(1)
  }
  const p = JSON.parse(fs.readFileSync(file, 'utf8'))
  const changes = p.changes || []
  const up = changes.filter(c => c.delta > 0 || c.newValue > c.oldValue)
  const down = changes.filter(c => c.newValue < c.oldValue)
  const pcts = changes.map(c => c.pct).sort((a, b) => a - b)
  const median = pcts.length ? pcts[Math.floor(pcts.length / 2)] : 0
  const top = [...changes].sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 10)
  const signals = readJson('data/real-price-signals.json', {})
  const asking = readJson('src/data/askingPercentiles.json', {})
  const lines = [
    `WEEKLY_PREPARE ${p.generatedAt || ''} 變化${changes.length}項 漲${up.length} 跌${down.length} 中位${median}%`,
    `訊號更新:${signals.meta?.updatedAt || '未知'} 議價區間窗口:${asking.meta?.window || '未知'}`,
    `順序修正:${(p.monotonicCorrections || []).length}處` +
      (p.monotonicCorrections || []).map(c => ` ${c.id}/${c.storage} ${c.from}->${c.to}`).join(''),
    '最大變化前10:',
    ...top.map(c => `${c.id} ${c.storage} ${c.oldValue}->${c.newValue} (${c.pct > 0 ? '+' : ''}${c.pct}%)`),
    `CONFIRM_CODE=${confirmCode(file)}`,
    '下一步:把以上整段貼回 crosswalk 等使用者確認。未確認禁止 apply。',
  ]
  fs.writeFileSync(path.join(root, 'data/weekly-summary.md'), lines.join('\n') + '\n')
  console.log(lines.join('\n'))
}

function apply() {
  const code = opt('confirm')
  const file = latestProposal()
  if (!file) { console.log('APPLY_REFUSED 找不到 proposal，先跑 prepare。'); process.exit(1) }
  if (!code || code !== confirmCode(file)) {
    console.log('APPLY_REFUSED 確認碼缺失或不符。必須由使用者看過 prepare 摘要後提供 CONFIRM_CODE。')
    process.exit(1)
  }
  const ageDays = (Date.now() - fs.statSync(file).mtimeMs) / 86400000
  if (ageDays > 3) { console.log('APPLY_REFUSED proposal 超過3天，重新 prepare。'); process.exit(1) }
  const p = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!p.proposed?.marketAvg) { console.log('APPLY_REFUSED proposal 格式錯誤。'); process.exit(1) }
  const target = path.join(root, 'src/data/marketAdjustments.json')
  fs.copyFileSync(target, target + '.bak')
  fs.writeFileSync(target, JSON.stringify(p.proposed, null, 2) + '\n')
  console.log(`APPLIED 價格已套用（變化${(p.changes || []).length}項），備份 marketAdjustments.json.bak`)
  if (!has('--no-push')) {
    run('git', ['add', 'src/data/marketAdjustments.json'])
    run('git', ['commit', '-m', `weekly price update ${p.generatedAt || ''}`])
    run('git', ['push'])
    console.log('PUSHED master')
  }
  if (!has('--no-deploy')) {
    if (!fs.existsSync(path.join(root, '.env.local')) && !fs.existsSync(path.join(root, '.env'))) {
      console.log('DEPLOY_STOP 找不到 .env.local/.env，停止部署並回報（不要新建或讀取內容）。')
      process.exit(1)
    }
    run('npm', ['run', 'deploy'])
    console.log('DEPLOYED 正式站')
  }
  console.log('WEEKLY_APPLY_DONE 把本段輸出貼回 crosswalk。')
}

if (mode === 'prepare') prepare()
else if (mode === 'apply') apply()
else { console.log('用法: node scripts/weekly-price.mjs prepare | apply --confirm=<碼>'); process.exit(1) }
