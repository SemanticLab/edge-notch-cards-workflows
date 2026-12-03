<script setup>
// Admin page (not linked from the card list): /admin/backfill
// Walks every minted card and adds the statements and reference blocks its
// engineer and artists are missing on the wikibase. The same logic runs
// automatically when a card is minted; this page is for cards minted before
// that existed, and is safe to run more than once.
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useAuthStore } from '../stores/auth.js'

const auth = useAuthStore()
const status = ref(null)
const error = ref('')
const cardIdsText = ref('')
const confirmWrite = ref(false)
const showAll = ref(false)
let timer = null

const headers = () => ({ 'Content-Type': 'application/json', 'x-session-token': auth.token })

async function fetchStatus() {
  if (!auth.isLoggedIn) return
  try {
    const res = await fetch('/api/wikibase/backfill-person-claims/status', { headers: headers() })
    if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`)
    status.value = await res.json()
    error.value = ''
  } catch (err) {
    error.value = err.message
  }
  clearTimeout(timer)
  if (status.value?.running) timer = setTimeout(fetchStatus, 1500)
}

async function start(dryRun) {
  error.value = ''
  const cardIds = cardIdsText.value.split(/[\s,]+/).map(s => s.trim()).filter(Boolean)
  try {
    const res = await fetch('/api/wikibase/backfill-person-claims', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ dryRun, ...(cardIds.length ? { cardIds } : {}) })
    })
    if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`)
    confirmWrite.value = false
    await fetchStatus()
  } catch (err) {
    error.value = err.message
  }
}

const summaryRows = computed(() =>
  Object.entries(status.value?.summary || {}).sort((a, b) => b[1] - a[1])
)
const progress = computed(() => {
  const s = status.value
  return s && s.total ? Math.round((s.done / s.total) * 100) : 0
})
const actions = computed(() => status.value?.actions || [])
const visibleActions = computed(() => showAll.value ? actions.value : actions.value.slice(0, 200))
const hasRun = computed(() => !!status.value?.startedAt)

function resultClass(a) {
  if (a.result === 'ok') return 'text-green-700'
  if (a.result === 'error') return 'text-red-700'
  if (a.result === 'skipped') return 'text-amber-700'
  return 'text-gray-400'
}

onMounted(fetchStatus)
// Logging in on this page: load the status once there is a session
watch(() => auth.isLoggedIn, (loggedIn) => { if (loggedIn) fetchStatus() })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
    <h1 class="text-xl font-semibold text-gray-900">Backfill person statements</h1>
    <p class="mt-2 text-sm text-gray-600">
      Goes through every minted card and adds what its engineer and artists are missing on the
      wikibase: member of Technical Services Program with the engineer or artist role, part of
      project, street address, and the reference block on each of those and on the employer.
      Nothing is changed or removed, only added, and running it again adds nothing twice.
    </p>

    <div v-if="!auth.isLoggedIn" class="mt-6 p-4 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
      Log in with your Wikibase account (top right) to use this page. Edits are made under that account.
    </div>

    <template v-else>
      <div class="mt-6 p-4 bg-white border border-gray-200 rounded-lg space-y-3">
        <label class="block text-sm text-gray-700">
          Only these card IDs (optional, separated by spaces or commas; empty means every card)
          <input v-model="cardIdsText" type="text" placeholder="B14-Robert-Parnes"
                 class="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
        </label>
        <div class="flex flex-wrap items-center gap-3">
          <button type="button" :disabled="status?.running"
                  class="px-4 py-2 text-sm font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-400"
                  @click="start(true)">
            Dry run (writes nothing)
          </button>
          <label class="flex items-center gap-2 text-sm text-gray-700">
            <input v-model="confirmWrite" type="checkbox" :disabled="status?.running" />
            Write to base.semlab.io as {{ auth.username }}
          </label>
          <button type="button" :disabled="status?.running || !confirmWrite"
                  class="px-4 py-2 text-sm font-medium rounded-md bg-purple-600 text-white hover:bg-purple-700 disabled:bg-gray-200 disabled:text-gray-400"
                  @click="start(false)">
            Run backfill
          </button>
        </div>
      </div>

      <div v-if="error" class="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{{ error }}</div>

      <div v-if="hasRun" class="mt-6">
        <div class="flex items-baseline justify-between">
          <h2 class="text-base font-semibold text-gray-900">
            {{ status.dryRun ? 'Dry run' : 'Backfill' }}
            <span v-if="status.running" class="font-normal text-gray-500">running, {{ status.done }} / {{ status.total }} cards<span v-if="status.currentCard">, {{ status.currentCard }}</span></span>
            <span v-else class="font-normal text-gray-500">finished</span>
          </h2>
          <span class="text-xs text-gray-400">started {{ status.startedAt }}<span v-if="status.startedBy"> by {{ status.startedBy }}</span></span>
        </div>
        <div class="mt-2 h-2 bg-gray-200 rounded-full overflow-hidden">
          <div class="h-full bg-blue-600 transition-all" :style="{ width: progress + '%' }"></div>
        </div>

        <div v-if="status.error" class="mt-3 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{{ status.error }}</div>

        <p class="mt-4 text-sm text-gray-700">
          {{ status.writes }} {{ status.dryRun ? 'change(s) would be made' : 'change(s)' }} on {{ status.cardsWithChanges }} card(s).
          <template v-if="!status.dryRun">
            Written: {{ status.results.ok }}. Already there: {{ status.results.skipped }}.
            <span :class="status.results.error ? 'text-red-700 font-medium' : ''">Failed: {{ status.results.error }}.</span>
          </template>
        </p>

        <table v-if="summaryRows.length" class="mt-3 text-sm">
          <tbody>
            <tr v-for="[kind, n] in summaryRows" :key="kind">
              <td class="pr-4 text-right tabular-nums text-gray-900">{{ n }}</td>
              <td class="text-gray-700">{{ kind }}</td>
            </tr>
          </tbody>
        </table>

        <div v-if="actions.length" class="mt-6 overflow-x-auto">
          <table class="min-w-full text-xs">
            <thead>
              <tr class="text-left text-gray-500 border-b border-gray-200">
                <th class="py-1 pr-3 font-medium">Card</th>
                <th class="py-1 pr-3 font-medium">Item</th>
                <th class="py-1 pr-3 font-medium">Change</th>
                <th class="py-1 pr-3 font-medium">Detail</th>
                <th class="py-1 font-medium">Result</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(a, i) in visibleActions" :key="i" class="border-b border-gray-100 align-top">
                <td class="py-1 pr-3 whitespace-nowrap">
                  <router-link :to="`/card/${a.cardId}`" class="text-blue-600 hover:underline">{{ a.cardId }}</router-link>
                </td>
                <td class="py-1 pr-3 whitespace-nowrap">
                  <a v-if="a.entity" :href="`https://base.semlab.io/wiki/Item:${a.entity}`" target="_blank" rel="noopener"
                     class="text-blue-600 hover:underline">{{ a.entity }}</a>
                </td>
                <td class="py-1 pr-3" :class="a.op === 'note' ? 'text-gray-500' : 'text-gray-900'">{{ a.kind }}</td>
                <td class="py-1 pr-3 text-gray-500">{{ a.detail || a.block || '' }}</td>
                <td class="py-1" :class="resultClass(a)">{{ a.result || (a.op === 'note' ? 'no change' : 'planned') }}<span v-if="a.error">: {{ a.error }}</span></td>
              </tr>
            </tbody>
          </table>
          <button v-if="actions.length > 200 && !showAll" type="button"
                  class="mt-3 text-sm text-blue-600 hover:underline" @click="showAll = true">
            Show all {{ actions.length }} rows
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
