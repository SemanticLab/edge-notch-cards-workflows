// Statements every person linked to an edge-notched card should carry, and the
// reference blocks that tie those statements back to the card.
//
//   engineer (front of the card)
//     P65 member of = Technical Services Program, P117 subject has role = engineer,
//         reference P26 = front block
//     P11 part of project = E.A.T. Technical Services Program Edge-Notched Cards
//     P152 street address (from the card), reference P26 = front block
//     P110 employer (the card's organisation), reference P26 = front block
//   artist (each entry on the back)
//     P65 member of = Technical Services Program, P117 subject has role = artist,
//         reference P26 = back block
//     P11 part of project
//
// Everything here is "ensure": the entity is read first and only what is
// missing gets written, so it is safe to run again on the same card. It is used
// by mint-card, by build-collaborators and by the backfill over cards minted
// before this existed.

import * as cardStore from './cardStore.js'

const WIKIBASE_INSTANCE = 'https://base.semlab.io'
// base.semlab.io sits behind a Cloudflare rule that requires this user agent
const WIKIBASE_USER_AGENT = 'semlab-data-process'

export const TSP = 'Q24347'            // Technical Services Program
export const ROLE_ENGINEER = 'Q19081'
export const ROLE_ARTIST = 'Q19157'
const PROJECT = 'Q28603'               // E.A.T. Technical Services Program Edge-Notched Cards
const PERSON = 'Q1'
const MONOLINGUAL_MAX = 400            // Wikibase limit for monolingual text

const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const isQid = (q) => typeof q === 'string' && /^Q\d+$/.test(q)

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

// Fetch entities with their claims. Returns Map(requested QID -> entity | null).
// Merged items come back as the entity they redirect to (entity.id is the
// target); deleted or unknown items come back as null.
export async function fetchEntities(qids) {
  const out = new Map()
  const unique = [...new Set(qids.filter(isQid))]
  const fetchBatch = async (batch) => {
    const url = `${WIKIBASE_INSTANCE}/w/api.php?` + new URLSearchParams({
      action: 'wbgetentities',
      ids: batch.join('|'),
      props: 'claims|info',
      format: 'json'
    })
    const res = await fetch(url, { headers: { 'User-Agent': WIKIBASE_USER_AGENT } })
    if (!res.ok) throw new Error(`Wikibase API error: ${res.status}`)
    const data = await res.json()
    if (data.error) throw new Error(`Wikibase API error: ${data.error.info || data.error.code}`)
    const byId = {}
    for (const [key, entity] of Object.entries(data.entities || {})) {
      byId[key] = entity
      if (entity.redirects?.from) byId[entity.redirects.from] = entity
    }
    return byId
  }
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50)
    const byId = await fetchBatch(batch)
    for (const qid of batch) {
      let entity = byId[qid]
      // Two requested ids redirecting to the same item only report one "from"
      if (!entity) entity = (await fetchBatch([qid]))[qid]
      out.set(qid, (!entity || entity.missing !== undefined) ? null : entity)
    }
  }
  return out
}

const itemValue = (claim) => claim.mainsnak?.datavalue?.value?.id
const qualifierItems = (claim, property) =>
  (claim.qualifiers?.[property] || []).map(s => s.datavalue?.value?.id).filter(Boolean)
const referenceBlocks = (claim) =>
  (claim.references || []).flatMap(r => (r.snaks?.P26 || []).map(s => s.datavalue?.value?.id)).filter(Boolean)
const claimsOf = (entity, property) => entity.claims?.[property] || []

// ---------------------------------------------------------------------------
// Planning. Each plan* function returns the actions needed and applies them to
// the in-memory entity, so a second look at the same entity (same person twice
// on a card, or a dry run over many cards) does not plan the same thing twice.
// ---------------------------------------------------------------------------

function simulateClaim(entity, property, mainValue, { qualifiers, references } = {}) {
  if (!entity.claims) entity.claims = {}
  if (!entity.claims[property]) entity.claims[property] = []
  const claim = { id: null, pending: true, mainsnak: { datavalue: { value: mainValue } } }
  if (qualifiers) {
    claim.qualifiers = {}
    for (const [p, v] of Object.entries(qualifiers)) claim.qualifiers[p] = [{ datavalue: { value: { id: v } } }]
  }
  if (references) {
    claim.references = references.map(r => ({
      snaks: Object.fromEntries(Object.entries(r).map(([p, v]) => [p, [{ datavalue: { value: { id: v } } }]]))
    }))
  }
  entity.claims[property].push(claim)
  return claim
}

function simulateReference(claim, blockQid) {
  if (!claim.references) claim.references = []
  claim.references.push({ snaks: { P26: [{ datavalue: { value: { id: blockQid } } }] } })
}

function planMemberOf(entity, who, role, blockQid) {
  const actions = []
  const roleName = role === ROLE_ENGINEER ? 'engineer' : 'artist'
  const claims = claimsOf(entity, 'P65').filter(c => itemValue(c) === TSP)

  let target = claims.find(c => qualifierItems(c, 'P117').includes(role))
  if (!target) {
    const withoutRole = claims.find(c => qualifierItems(c, 'P117').length === 0)
    if (withoutRole) {
      // A bare "member of TSP" statement: give it the role
      actions.push({
        op: 'set-qualifier', kind: `${who}: add role "${roleName}" to member of`,
        entity: entity.id, guid: withoutRole.id, property: 'P117', value: role
      })
      if (!withoutRole.qualifiers) withoutRole.qualifiers = {}
      withoutRole.qualifiers.P117 = [{ datavalue: { value: { id: role } } }]
      target = withoutRole
    } else {
      // No statement at all, or only statements carrying a different role:
      // add a separate statement for this role
      const kind = claims.length
        ? `${who}: add second member of statement (role "${roleName}")`
        : `${who}: add member of + role "${roleName}"`
      const references = blockQid ? [{ P26: blockQid }] : undefined
      actions.push({
        op: 'create-claim', kind, entity: entity.id, property: 'P65', value: TSP,
        qualifiers: { P117: role }, references
      })
      simulateClaim(entity, 'P65', { id: TSP }, { qualifiers: { P117: role }, references })
      return actions
    }
  }
  if (blockQid && !referenceBlocks(target).includes(blockQid)) {
    actions.push({
      op: 'add-reference', kind: `${who}: add reference block to member of`,
      entity: entity.id, guid: target.id, property: 'P65', block: blockQid
    })
    simulateReference(target, blockQid)
  }
  return actions
}

function planPartOfProject(entity, who) {
  if (claimsOf(entity, 'P11').some(c => itemValue(c) === PROJECT)) return []
  simulateClaim(entity, 'P11', { id: PROJECT })
  return [{ op: 'create-claim', kind: `${who}: add part of project`, entity: entity.id, property: 'P11', value: PROJECT }]
}

const flattenText = (t) => String(t).replace(/\s+/g, ' ').trim()
const addressTokens = (t) => flattenText(t).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(Boolean)

// True when two addresses are the same apart from punctuation, case, or a
// small correction (e.g. the card JSON was edited after the person was minted).
function sameAddress(a, b) {
  const ta = addressTokens(a), tb = addressTokens(b)
  if (ta.join(' ') === tb.join(' ')) return true
  const sa = new Set(ta), sb = new Set(tb)
  const shared = [...sa].filter(t => sb.has(t)).length
  const union = new Set([...sa, ...sb]).size
  if (union === 0) return false
  const overlap = shared / union
  if (overlap >= 0.6) return true
  // Same numbers (house, box, zip) but different spelling around them:
  // "Rural Route 1 Box 25013, Penkasie, Pennsylvania" / "R.R.1 Box 25013, Penkasie, Pa."
  const numbers = (set) => [...set].filter(t => /\d/.test(t))
  const na = numbers(sa), nb = numbers(sb)
  const subset = (x, y) => x.length > 0 && x.every(t => y.includes(t))
  return overlap >= 0.3 && (subset(na, nb) || subset(nb, na))
}

function planAddress(entity, rawAddress, blockQid) {
  if (!rawAddress || rawAddress === 'null') return []
  const address = flattenText(rawAddress)
  if (!address) return []
  if (!blockQid) return [{ op: 'note', kind: 'engineer: address skipped (no front block)', entity: entity.id }]

  const claims = claimsOf(entity, 'P152')
  // Some address already cites this card: someone has dealt with it
  if (claims.some(c => referenceBlocks(c).includes(blockQid))) return []

  const match = claims.find(c => sameAddress(c.mainsnak?.datavalue?.value?.text || '', address))
  if (match) {
    simulateReference(match, blockQid)
    return [{
      op: 'add-reference', kind: 'engineer: add reference block to street address',
      entity: entity.id, guid: match.id, property: 'P152', block: blockQid,
      detail: match.mainsnak?.datavalue?.value?.text
    }]
  }
  if (address.length > MONOLINGUAL_MAX) {
    return [{ op: 'note', kind: 'engineer: address skipped (longer than 400 characters)', entity: entity.id, detail: address }]
  }
  const existing = claims.map(c => c.mainsnak?.datavalue?.value?.text).filter(Boolean)
  const references = [{ P26: blockQid }]
  simulateClaim(entity, 'P152', { text: address, language: 'en' }, { references })
  return [{
    op: 'create-claim',
    kind: existing.length ? 'engineer: add second street address + reference block' : 'engineer: add street address + reference block',
    entity: entity.id, property: 'P152', value: { text: address, language: 'en' }, references,
    detail: existing.length ? `card: ${address} | already on item: ${existing.join(' / ')}` : address
  }]
}

function planEmployer(entity, orgQid, orgEntity, blockQid, createEmployer) {
  if (!orgQid || !blockQid) return []
  const claims = claimsOf(entity, 'P110')
  // Some employer statement already cites this card: someone has dealt with it
  if (claims.some(c => referenceBlocks(c).includes(blockQid))) return []
  if (!orgEntity) {
    return [{ op: 'note', kind: 'engineer: employer skipped (organisation item no longer exists)', entity: entity.id, detail: orgQid }]
  }
  const resolvedOrg = orgEntity.id
  const mine = claims.find(c => itemValue(c) === resolvedOrg)
  if (mine) {
    simulateReference(mine, blockQid)
    return [{
      op: 'add-reference', kind: 'engineer: add reference block to employer',
      entity: entity.id, guid: mine.id, property: 'P110', block: blockQid, detail: resolvedOrg
    }]
  }
  if (!createEmployer) {
    // Backfill: the employer may have been changed by hand on the wikibase
    return [{ op: 'note', kind: 'engineer: employer on card is not on the item (left for review)', entity: entity.id, detail: resolvedOrg }]
  }
  const references = [{ P26: blockQid }]
  simulateClaim(entity, 'P110', { id: resolvedOrg }, { references })
  return [{
    op: 'create-claim', kind: 'engineer: add employer + reference block',
    entity: entity.id, property: 'P110', value: resolvedOrg, references
  }]
}

const isPerson = (entity) => claimsOf(entity, 'P1').some(c => itemValue(c) === PERSON)

export function planEngineer(entity, { frontBlockQid, address, orgQid, orgEntity, createEmployer }) {
  if (!isPerson(entity)) {
    return [{ op: 'note', kind: 'engineer: skipped (item is not a person)', entity: entity.id }]
  }
  return [
    ...planMemberOf(entity, 'engineer', ROLE_ENGINEER, frontBlockQid),
    ...planPartOfProject(entity, 'engineer'),
    ...planAddress(entity, address, frontBlockQid),
    ...planEmployer(entity, orgQid, orgEntity, frontBlockQid, createEmployer),
  ]
}

export function planArtist(entity, { backBlockQid }) {
  if (!isPerson(entity)) {
    return [{ op: 'note', kind: 'artist: skipped (item is not a person)', entity: entity.id }]
  }
  return [
    ...planMemberOf(entity, 'artist', ROLE_ARTIST, backBlockQid),
    ...planPartOfProject(entity, 'artist'),
  ]
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

async function applyAction(wbEdit, action) {
  if (action.op === 'create-claim') {
    await wbEdit.claim.create({
      id: action.entity,
      property: action.property,
      value: action.value,
      ...(action.qualifiers ? { qualifiers: action.qualifiers } : {}),
      ...(action.references ? { references: action.references } : {}),
    })
  } else if (action.op === 'set-qualifier') {
    await wbEdit.qualifier.set({ guid: action.guid, property: action.property, value: action.value })
  } else if (action.op === 'add-reference') {
    await wbEdit.reference.set({ guid: action.guid, snaks: { P26: action.block } })
  }
}

// Run the planned actions. A failure on one action does not stop the others;
// each action gets a result of 'ok', 'skipped' (reference already there) or
// 'error'.
export async function applyActions(wbEdit, actions, { pauseMs = 0 } = {}) {
  for (const action of actions) {
    if (action.op === 'note') continue
    if (!action.guid && action.op !== 'create-claim') {
      // Targets a statement planned earlier in this run but not yet re-read
      action.result = 'error'
      action.error = 'statement was not available yet; run again'
      continue
    }
    try {
      await applyAction(wbEdit, action)
      action.result = 'ok'
    } catch (err) {
      const message = err?.message || String(err)
      if (message.includes('reference with hash')) {
        action.result = 'skipped'
        action.error = message
      } else {
        action.result = 'error'
        action.error = message
        console.warn(`personClaims: ${action.kind} on ${action.entity} failed: ${message}`)
      }
    }
    if (pauseMs) await sleep(pauseMs)
  }
  return actions
}

// Plan (and unless dryRun, write) everything the people on one card are missing.
//   createEmployer: add the employer statement when the engineer lacks it. True
//     while minting; false for the backfill, where a missing employer usually
//     means someone changed it by hand.
//   cache: Map of already-fetched entities. Only pass one for a dry run, where
//     planned changes must be remembered instead of re-read.
export async function ensureCardPeople({
  wbEdit, cardId, engineerQid, orgQid, address, frontBlockQid, backBlockQid,
  artistQids = [], dryRun = false, createEmployer = true, cache = null, pauseMs = 0
}) {
  const artists = [...new Set(artistQids.filter(isQid))]
  const wanted = [engineerQid, orgQid, ...artists].filter(isQid)
  const entities = cache || new Map()
  const missing = wanted.filter(q => !entities.has(q))
  if (missing.length) {
    for (const [qid, entity] of await fetchEntities(missing)) entities.set(qid, entity)
  }
  // Two QIDs that resolve to the same item (a merge) must share one object so
  // planned changes are seen by both
  const byResolved = new Map()
  const get = (qid) => {
    const entity = entities.get(qid)
    if (!entity) return null
    if (!byResolved.has(entity.id)) byResolved.set(entity.id, entity)
    return byResolved.get(entity.id)
  }

  const actions = []
  const tag = (list, role, qid) => list.forEach(a => actions.push({ cardId, role, qid, ...a }))

  const engineer = isQid(engineerQid) ? get(engineerQid) : null
  if (!engineer) {
    actions.push({ cardId, role: 'engineer', qid: engineerQid, op: 'note', kind: 'engineer: skipped (item no longer exists)', entity: engineerQid })
  } else {
    tag(planEngineer(engineer, {
      frontBlockQid, address, orgQid, orgEntity: isQid(orgQid) ? get(orgQid) : null, createEmployer
    }), 'engineer', engineerQid)
  }

  if (backBlockQid) {
    for (const artistQid of artists) {
      const artist = get(artistQid)
      if (!artist) {
        actions.push({ cardId, role: 'artist', qid: artistQid, op: 'note', kind: 'artist: skipped (item no longer exists)', entity: artistQid })
        continue
      }
      tag(planArtist(artist, { backBlockQid }), 'artist', artistQid)
    }
  }

  if (!dryRun) await applyActions(wbEdit, actions, { pauseMs })
  return actions
}

// Pull what ensureCardPeople needs out of a card's front and back JSON.
export function cardPeopleParams(cardId, front, back) {
  return {
    cardId,
    engineerQid: front?.wikibase_person_qid || null,
    orgQid: front?.wikibase_org_qid || null,
    address: front?.contactInformation?.residentialAddress || null,
    frontBlockQid: front?.block_qid || null,
    backBlockQid: back?.block_qid || null,
    artistQids: (back?.entries || []).map(e => e.wikibase_person_qid).filter(Boolean),
  }
}

// ---------------------------------------------------------------------------
// Backfill over cards that are already minted
// ---------------------------------------------------------------------------

const job = {
  running: false, dryRun: true, startedAt: null, finishedAt: null, startedBy: null,
  total: 0, done: 0, currentCard: null, actions: [], error: null
}

export function getBackfillStatus({ withActions = true } = {}) {
  const summary = {}
  const results = { ok: 0, skipped: 0, error: 0 }
  for (const a of job.actions) {
    summary[a.kind] = (summary[a.kind] || 0) + 1
    if (a.result) results[a.result]++
  }
  const cardsWithChanges = new Set(job.actions.filter(a => a.op !== 'note').map(a => a.cardId)).size
  return {
    running: job.running, dryRun: job.dryRun, startedAt: job.startedAt, finishedAt: job.finishedAt,
    startedBy: job.startedBy, total: job.total, done: job.done, currentCard: job.currentCard,
    error: job.error, cardsWithChanges,
    writes: job.actions.filter(a => a.op !== 'note').length,
    results, summary,
    ...(withActions ? { actions: job.actions } : {})
  }
}

// Walk the minted cards and add whatever their people are missing. Runs in the
// background of the server process; poll getBackfillStatus() for progress.
export async function runBackfill({ wbEdit, dryRun = true, cardIds = null, startedBy = null, pauseMs = 150 } = {}) {
  if (job.running) throw new Error('A backfill is already running')
  if (!dryRun && !wbEdit) throw new Error('A Wikibase session is required to write')
  const ids = (cardIds && cardIds.length) ? cardIds : cardStore.listAllCardIds()
  Object.assign(job, {
    running: true, dryRun, startedAt: new Date().toISOString(), finishedAt: null, startedBy,
    total: ids.length, done: 0, currentCard: null, actions: [], error: null
  })
  try {
    const minted = []
    for (const id of ids) {
      let card
      try { card = await cardStore.getCard(id) } catch { card = null }
      const params = card?.front ? cardPeopleParams(id, card.front, card.back) : null
      // Only cards that have been minted (document + front block) and have an engineer
      if (params && card.front.document_qid && params.frontBlockQid && params.engineerQid) minted.push(params)
      else job.done++
    }
    // A dry run reads every item once up front and remembers its own planned
    // changes. A real run re-reads each card's people just before writing.
    let cache = null
    if (dryRun) {
      cache = await fetchEntities(minted.flatMap(p => [p.engineerQid, p.orgQid, ...p.artistQids]))
    }
    for (const params of minted) {
      job.currentCard = params.cardId
      try {
        const actions = await ensureCardPeople({ wbEdit, ...params, dryRun, createEmployer: false, cache, pauseMs })
        job.actions.push(...actions)
      } catch (err) {
        job.actions.push({
          cardId: params.cardId, role: 'card', op: 'note', kind: 'card failed', result: 'error',
          error: err?.message || String(err)
        })
        console.warn(`Backfill: card ${params.cardId} failed: ${err?.message || err}`)
      }
      job.done++
    }
  } catch (err) {
    job.error = err?.message || String(err)
    console.error('Backfill failed:', err)
  } finally {
    job.running = false
    job.currentCard = null
    job.finishedAt = new Date().toISOString()
  }
  return getBackfillStatus()
}
