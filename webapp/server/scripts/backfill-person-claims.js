// Dry run of the person-statement backfill: reports what the backfill would add
// to the wikibase for every minted card. Writes nothing and needs no login.
// (The real run goes through POST /api/wikibase/backfill-person-claims, which
// uses the logged-in user's Wikibase session.)
//
//   node server/scripts/backfill-person-claims.js [--data DIR] [--json FILE] [CARD_ID ...]

import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import * as cardStore from '../lib/cardStore.js'
import { runBackfill } from '../lib/personClaims.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const take = (flag) => {
  const i = args.indexOf(flag)
  if (i === -1) return null
  return args.splice(i, 2)[1]
}
const dataDir = take('--data') || process.env.DATA_DIR || path.join(__dirname, '../../../data')
const jsonOut = take('--json')
const cardIds = args

await cardStore.init(dataDir)
const status = await runBackfill({ dryRun: true, cardIds })

console.log(`\nDry run over ${status.total} card(s): ${status.writes} change(s) on ${status.cardsWithChanges} card(s)\n`)
for (const [kind, n] of Object.entries(status.summary).sort((a, b) => b[1] - a[1])) {
  console.log(String(n).padStart(6), ' ', kind)
}
if (status.error) console.log('\nERROR:', status.error)
if (jsonOut) {
  await fs.writeFile(jsonOut, JSON.stringify(status, null, 2))
  console.log(`\nFull list written to ${jsonOut}`)
}
process.exit(0)
