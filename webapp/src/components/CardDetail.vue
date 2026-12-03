<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCardApi } from '../composables/useCardApi.js'
import FrontCard from './FrontCard.vue'
import BackCard from './BackCard.vue'

const route = useRoute()
const router = useRouter()
const api = useCardApi()

const cardId = computed(() => route.params.id)

// Data state
const card = ref(null)
const loading = ref(true)
const error = ref(null)
const saving = ref(false)
const complete = ref(false)

// Original data for dirty comparison
const originalFront = ref(null)
const originalBack = ref(null)

// Current editable data
const currentFront = ref(null)
const currentBack = ref(null)

// Toast state
const toast = ref({ show: false, message: '', type: 'success' })
let toastTimer = null

function showToast(message, type = 'success', duration = 3000) {
  clearTimeout(toastTimer)
  toast.value = { show: true, message, type }
  toastTimer = setTimeout(() => {
    toast.value.show = false
  }, duration)
}

// Dirty state
const isDirty = computed(() => {
  const frontDirty = JSON.stringify(currentFront.value) !== JSON.stringify(originalFront.value)
  const backDirty = JSON.stringify(currentBack.value) !== JSON.stringify(originalBack.value)
  return frontDirty || backDirty
})

const isFrontDirty = computed(() => {
  return JSON.stringify(currentFront.value) !== JSON.stringify(originalFront.value)
})

const isBackDirty = computed(() => {
  return JSON.stringify(currentBack.value) !== JSON.stringify(originalBack.value)
})

// Computed URLs
const frontImageUrl = computed(() => {
  if (!card.value?.images?.front) return ''
  return `/api/images/${encodeURIComponent(card.value.images.front)}`
})

const backImageUrl = computed(() => {
  if (!card.value?.images?.back) return ''
  return `/api/images/${encodeURIComponent(card.value.images.back)}`
})

const backImageFilename = computed(() => {
  if (!card.value?.images?.back) return ''
  return card.value.images.back
})

// Which batch tab this card lives in, so the badge and back link match the list
const batchInfo = computed(() => {
  const b = card.value?.batch === 2 ? 2 : 1
  return b === 2
    ? { batch: 2, label: 'New batch', cls: 'bg-amber-100 text-amber-800' }
    : { batch: 1, label: 'Existing cards', cls: 'bg-blue-100 text-blue-800' }
})
const listLink = computed(() => ({ path: '/', query: { batch: String(batchInfo.value.batch) } }))

const cardName = computed(() => {
  if (!card.value) return 'Loading...'
  if (currentFront.value?.personalIdentification?.fullName) {
    return currentFront.value.personalIdentification.fullName
  }
  return card.value.name || 'Unnamed Card'
})

// Fetch card data
async function fetchCard() {
  loading.value = true
  error.value = null
  try {
    const data = await api.getCard(cardId.value)
    card.value = data
    complete.value = !!data.complete
    originalFront.value = data.front ? JSON.parse(JSON.stringify(data.front)) : null
    originalBack.value = data.back ? JSON.parse(JSON.stringify(data.back)) : null
    currentFront.value = data.front ? JSON.parse(JSON.stringify(data.front)) : null
    currentBack.value = data.back ? JSON.parse(JSON.stringify(data.back)) : null
    checkSuggestedQids()
  } catch (err) {
    error.value = err.message || 'Failed to load card'
    console.error('Failed to fetch card:', err)
  } finally {
    loading.value = false
  }
}

// Verify suggested Wikibase QIDs still exist and haven't been merged
const wikibaseQidStatuses = ref({})

function collectSuggestedWikibaseQids() {
  const qids = new Set()
  const addCandidates = (list) => {
    for (const c of list || []) {
      if (c?.qid) qids.add(c.qid)
    }
  }
  addCandidates(currentFront.value?.wikibase_candidates)
  addCandidates(currentFront.value?.wikibase_org_candidates)
  for (const entry of currentBack.value?.entries || []) {
    addCandidates(entry?.wikibase_candidates)
  }
  return [...qids]
}

async function checkSuggestedQids() {
  wikibaseQidStatuses.value = {}
  const qids = collectSuggestedWikibaseQids()
  if (qids.length === 0) return
  try {
    const result = await api.checkWikibaseQids(qids)
    wikibaseQidStatuses.value = result.statuses || {}
    const bad = Object.values(wikibaseQidStatuses.value)
      .filter(s => s.status === 'merged' || s.status === 'missing').length
    if (bad > 0) {
      showToast(`${bad} suggested Wikibase item(s) have been merged or deleted`, 'warning', 6000)
    }
  } catch (err) {
    console.error('Failed to check suggested Wikibase QIDs:', err)
  }
}

// Save changes
async function save() {
  if (!isDirty.value || saving.value) return
  saving.value = true
  try {
    const promises = []
    if (isFrontDirty.value && currentFront.value) {
      promises.push(api.updateFront(cardId.value, currentFront.value))
    }
    if (isBackDirty.value && currentBack.value) {
      promises.push(api.updateBack(cardId.value, currentBack.value))
    }
    await Promise.all(promises)

    // Update originals after successful save
    originalFront.value = currentFront.value ? JSON.parse(JSON.stringify(currentFront.value)) : null
    originalBack.value = currentBack.value ? JSON.parse(JSON.stringify(currentBack.value)) : null

    showToast('Changes saved successfully', 'success')
  } catch (err) {
    console.error('Failed to save:', err)
    showToast('Failed to save changes: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    saving.value = false
  }
}

// Front/back update handlers
function onFrontUpdate(updated) {
  currentFront.value = updated
}

function onBackUpdate(updated) {
  currentBack.value = updated
}

// Toggle complete
async function toggleComplete() {
  try {
    const result = await api.toggleComplete(cardId.value, !complete.value)
    complete.value = result.complete
    showToast(result.complete ? 'Marked as complete' : 'Marked as incomplete', 'success')
  } catch (err) {
    console.error('Failed to toggle complete:', err)
    showToast('Failed to toggle complete', 'error')
  }
}

// Mint person in Wikibase
const minting = ref(false)
async function onMintPerson() {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintPerson(cardId.value)
    currentFront.value.wikibase_person_qid = result.qid
    originalFront.value.wikibase_person_qid = result.qid
    showToast(`Minted ${result.qid} in Wikibase`, 'success')
  } catch (err) {
    console.error('Failed to mint person:', err)
    showToast('Failed to mint: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Mint person from Wikidata match
async function onMintPersonFromWikidata(wikidataQid) {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintPersonFromWikidata(cardId.value, wikidataQid)
    currentFront.value.wikibase_person_qid = result.qid
    originalFront.value.wikibase_person_qid = result.qid
    showToast(`Minted ${result.qid} from Wikidata ${wikidataQid}`, 'success')
  } catch (err) {
    console.error('Failed to mint person from Wikidata:', err)
    showToast('Failed to mint: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Manually set or remove person QID
async function onSetPersonQid(qid) {
  const oldQid = originalFront.value?.wikibase_person_qid
  try {
    if (qid === null) {
      delete currentFront.value.wikibase_person_qid
    } else {
      currentFront.value.wikibase_person_qid = qid
    }
    const frontData = JSON.parse(JSON.stringify(currentFront.value))
    await api.updateFront(cardId.value, frontData)
    if (qid === null) {
      delete originalFront.value.wikibase_person_qid
      showToast('Removed person QID', 'success')
    } else {
      originalFront.value.wikibase_person_qid = qid
      showToast(`Set person QID to ${qid}`, 'success')
    }
  } catch (err) {
    console.error('Failed to set person QID:', err)
    if (oldQid) {
      currentFront.value.wikibase_person_qid = oldQid
    } else {
      delete currentFront.value.wikibase_person_qid
    }
    showToast('Failed to set QID: ' + (err.message || 'Unknown error'), 'error')
  }
}

// Mint org in Wikibase
async function onMintOrg(orgTypeQid) {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintOrg(cardId.value, orgTypeQid)
    currentFront.value.wikibase_org_qid = result.qid
    originalFront.value.wikibase_org_qid = result.qid
    showToast(`Minted org ${result.qid} in Wikibase`, 'success')
  } catch (err) {
    console.error('Failed to mint org:', err)
    showToast('Failed to mint org: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Mint org from Wikidata match
async function onMintOrgFromWikidata(wikidataQid, orgTypeQid) {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintOrgFromWikidata(cardId.value, wikidataQid, orgTypeQid)
    currentFront.value.wikibase_org_qid = result.qid
    originalFront.value.wikibase_org_qid = result.qid
    showToast(`Minted org ${result.qid} from Wikidata ${wikidataQid}`, 'success')
  } catch (err) {
    console.error('Failed to mint org from Wikidata:', err)
    showToast('Failed to mint org: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Manually set or remove org QID
async function onSetOrgQid(qid) {
  const oldQid = originalFront.value?.wikibase_org_qid
  try {
    if (qid === null) {
      delete currentFront.value.wikibase_org_qid
    } else {
      currentFront.value.wikibase_org_qid = qid
    }
    const frontData = JSON.parse(JSON.stringify(currentFront.value))
    await api.updateFront(cardId.value, frontData)
    if (qid === null) {
      delete originalFront.value.wikibase_org_qid
      showToast('Removed org QID', 'success')
    } else {
      originalFront.value.wikibase_org_qid = qid
      showToast(`Set org QID to ${qid}`, 'success')
    }
  } catch (err) {
    console.error('Failed to set org QID:', err)
    if (oldQid) {
      currentFront.value.wikibase_org_qid = oldQid
    } else {
      delete currentFront.value.wikibase_org_qid
    }
    showToast('Failed to set QID: ' + (err.message || 'Unknown error'), 'error')
  }
}

// Mint back artist
async function onMintBackArtist(entryIndex) {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintBackArtist(cardId.value, entryIndex)
    currentBack.value.entries[entryIndex].wikibase_person_qid = result.qid
    originalBack.value.entries[entryIndex].wikibase_person_qid = result.qid
    showToast(`Minted artist ${result.qid} in Wikibase`, 'success')
  } catch (err) {
    console.error('Failed to mint back artist:', err)
    showToast('Failed to mint artist: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Mint back artist from Wikidata match
async function onMintBackArtistFromWikidata(entryIndex, wikidataQid) {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintBackArtistFromWikidata(cardId.value, entryIndex, wikidataQid)
    currentBack.value.entries[entryIndex].wikibase_person_qid = result.qid
    originalBack.value.entries[entryIndex].wikibase_person_qid = result.qid
    showToast(`Minted artist ${result.qid} from Wikidata ${wikidataQid}`, 'success')
  } catch (err) {
    console.error('Failed to mint back artist from Wikidata:', err)
    showToast('Failed to mint artist: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Manually set or remove back artist QID
async function onSetBackArtistQid(entryIndex, qid) {
  const oldQid = originalBack.value?.entries?.[entryIndex]?.wikibase_person_qid
  try {
    if (qid === null) {
      delete currentBack.value.entries[entryIndex].wikibase_person_qid
    } else {
      currentBack.value.entries[entryIndex].wikibase_person_qid = qid
    }
    const backData = JSON.parse(JSON.stringify(currentBack.value))
    await api.updateBack(cardId.value, backData)
    if (qid === null) {
      delete originalBack.value.entries[entryIndex].wikibase_person_qid
      showToast('Removed artist QID', 'success')
    } else {
      originalBack.value.entries[entryIndex].wikibase_person_qid = qid
      showToast(`Set artist QID to ${qid}`, 'success')
    }
  } catch (err) {
    console.error('Failed to set artist QID:', err)
    if (oldQid) {
      currentBack.value.entries[entryIndex].wikibase_person_qid = oldQid
    } else {
      delete currentBack.value.entries[entryIndex].wikibase_person_qid
    }
    showToast('Failed to set QID: ' + (err.message || 'Unknown error'), 'error')
  }
}

// Mint card in Wikibase (creates document + front block + back block + uploads to S3)
async function onMintCard() {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.mintCard(cardId.value)
    // Save document_qid and block_qid to both front and back
    currentFront.value.document_qid = result.documentQid
    currentFront.value.block_qid = result.frontBlockQid
    originalFront.value.document_qid = result.documentQid
    originalFront.value.block_qid = result.frontBlockQid
    if (currentBack.value) {
      currentBack.value.document_qid = result.documentQid
      currentBack.value.block_qid = result.backBlockQid
      originalBack.value.document_qid = result.documentQid
      originalBack.value.block_qid = result.backBlockQid
    }
    const docNote = result.reusedDocument ? ' (existing)' : ''
    const minted = `Minted card: doc=${result.documentQid}${docNote}, front block=${result.frontBlockQid}, back block=${result.backBlockQid}`
    // The card is minted, but some statements / reference blocks on the
    // engineer or artists could not be added. Minting again retries them.
    const failed = result.personClaims?.errors || []
    if (failed.length) {
      const details = failed.map(s => `• ${s.step} — ${s.reason}`).join('\n')
      showToast(`${minted}\nCould not add ${failed.length} statement(s) or reference block(s) on the people:\n${details}`, 'warning', 15000)
    } else {
      showToast(minted, 'success')
    }
  } catch (err) {
    console.error('Failed to mint card:', err)
    showToast('Failed to mint card: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Manually set document QID
async function onSetDocumentQid(qid) {
  if (qid === null) {
    delete currentFront.value.document_qid
    delete currentFront.value.block_qid
    delete currentFront.value.collaborators_built
    if (currentBack.value) {
      delete currentBack.value.document_qid
      delete currentBack.value.block_qid
      delete currentBack.value.collaborators_built
    }
  } else {
    currentFront.value.document_qid = qid
    if (currentBack.value) {
      currentBack.value.document_qid = qid
    }
  }
  try {
    const promises = []
    promises.push(api.updateFront(cardId.value, currentFront.value))
    if (currentBack.value) {
      promises.push(api.updateBack(cardId.value, currentBack.value))
    }
    await Promise.all(promises)
    originalFront.value = JSON.parse(JSON.stringify(currentFront.value))
    if (currentBack.value) {
      originalBack.value = JSON.parse(JSON.stringify(currentBack.value))
    }
    showToast(qid ? `Document QID set to ${qid}` : 'Document QID removed', 'success')
  } catch (err) {
    showToast('Failed to save: ' + (err.message || 'Unknown error'), 'error')
  }
}

// Build proposed collaborator relationships
async function onBuildCollaborators() {
  if (minting.value) return
  minting.value = true
  try {
    const result = await api.buildCollaborators(cardId.value)
    // Set flag to hide the button
    currentFront.value.collaborators_built = true
    originalFront.value.collaborators_built = true
    if (currentBack.value) {
      currentBack.value.collaborators_built = true
      originalBack.value.collaborators_built = true
    }
    // Persist the flag
    const promises = []
    promises.push(api.updateFront(cardId.value, currentFront.value))
    if (currentBack.value) {
      promises.push(api.updateBack(cardId.value, currentBack.value))
    }
    await Promise.all(promises)
    const skipped = result.skipped || []
    if (skipped.length) {
      const details = skipped.map(s => `• ${s.step} — ${s.reason}`).join('\n')
      showToast(
        `Built ${result.created} collaborator relationship(s); ${skipped.length} step(s) skipped or failed:\n${details}`,
        'warning',
        10000
      )
    } else {
      showToast(`Built ${result.created} collaborator relationship(s)`, 'success')
    }
  } catch (err) {
    console.error('Failed to build collaborators:', err)
    showToast('Failed to build collaborators: ' + (err.message || 'Unknown error'), 'error')
  } finally {
    minting.value = false
  }
}

// Keyboard shortcut: Ctrl+S / Cmd+S
function handleKeydown(event) {
  if ((event.ctrlKey || event.metaKey) && event.key === 's') {
    event.preventDefault()
    if (isDirty.value) save()
  }
}

// Warn before leaving with unsaved changes
function beforeUnloadHandler(event) {
  if (isDirty.value) {
    event.preventDefault()
    event.returnValue = ''
  }
}

onMounted(() => {
  fetchCard()
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('beforeunload', beforeUnloadHandler)
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('beforeunload', beforeUnloadHandler)
  clearTimeout(toastTimer)
})

// Re-fetch if card ID changes
watch(cardId, () => {
  fetchCard()
})
</script>

<template>
  <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
    <!-- Loading state -->
    <div v-if="loading" class="flex items-center justify-center py-20">
      <div class="flex items-center gap-3 text-gray-500">
        <svg class="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
        <span>Loading card...</span>
      </div>
    </div>

    <!-- Error state -->
    <div v-else-if="error" class="py-20 text-center">
      <div class="bg-red-50 border border-red-200 rounded-lg p-6 inline-block">
        <p class="text-red-700 font-medium">Failed to load card</p>
        <p class="text-red-600 text-sm mt-1">{{ error }}</p>
        <div class="mt-4 flex gap-3 justify-center">
          <button
            class="px-4 py-2 text-sm bg-red-600 text-white rounded-md hover:bg-red-700 transition-colors"
            @click="fetchCard"
          >
            Retry
          </button>
          <router-link
            to="/"
            class="px-4 py-2 text-sm border border-gray-300 rounded-md hover:bg-gray-50 transition-colors"
          >
            Back to list
          </router-link>
        </div>
      </div>
    </div>

    <!-- Card detail -->
    <template v-else-if="card">
      <!-- Header -->
      <div class="flex items-center justify-between mb-6">
        <div class="flex items-center gap-3">
          <router-link
            :to="listLink"
            class="text-gray-400 hover:text-gray-600 transition-colors"
            title="Back to list"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7" />
            </svg>
          </router-link>
          <h1 class="text-xl font-semibold text-gray-900">{{ cardName }}</h1>
          <span
            class="text-xs px-2 py-0.5 rounded-full font-medium"
            :class="batchInfo.cls"
            :title="batchInfo.batch === 2 ? 'October 2026 scan batch' : 'Original card set'"
          >
            {{ batchInfo.label }}
          </span>
          <span
            v-if="isDirty"
            class="text-xs px-2 py-0.5 bg-amber-100 text-amber-700 rounded-full font-medium"
          >
            Unsaved changes
          </span>
        </div>
        <div class="flex items-center gap-3">
          <button
            class="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium transition-colors"
            :class="complete
              ? 'bg-green-100 text-green-700 hover:bg-green-200'
              : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
            @click="toggleComplete"
          >
            <span
              class="inline-block w-3 h-3 rounded-full border-2"
              :class="complete
                ? 'bg-green-500 border-green-500'
                : 'bg-white border-gray-400'"
            ></span>
            {{ complete ? 'Complete' : 'Incomplete' }}
          </button>
          <span class="text-sm text-gray-400 font-mono">{{ card.id }}</span>
        </div>
      </div>

      <!-- Front card section -->
      <div class="mb-8">
        <h2 class="text-lg font-semibold text-gray-800 mb-3 flex items-center gap-2">
          <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
          Front
        </h2>
        <FrontCard
          :front="currentFront"
          :image-url="frontImageUrl"
          :minting="minting"
          :qid-statuses="wikibaseQidStatuses"
          @update:front="onFrontUpdate"
          @mint-person="onMintPerson"
          @mint-person-from-wikidata="onMintPersonFromWikidata"
          @set-person-qid="onSetPersonQid"
          @mint-org="onMintOrg"
          @mint-org-from-wikidata="onMintOrgFromWikidata"
          @set-org-qid="onSetOrgQid"
        />
      </div>

      <!-- Back card section -->
      <div class="mb-24">
        <h2 class="text-lg font-semibold text-gray-800 mb-3 flex items-center gap-2">
          <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
          </svg>
          Back
        </h2>
        <BackCard
          :back="currentBack"
          :image-url="backImageUrl"
          :image-filename="backImageFilename"
          :minting="minting"
          :qid-statuses="wikibaseQidStatuses"
          :engineer-qid="currentFront?.wikibase_person_qid || null"
          :document-qid="currentFront?.document_qid || null"
          :front-block-qid="currentFront?.block_qid || null"
          :back-block-qid="currentBack?.block_qid || null"
          :collaborators-built="!!currentBack?.collaborators_built"
          @update:back="onBackUpdate"
          @mint-artist="onMintBackArtist"
          @mint-artist-from-wikidata="onMintBackArtistFromWikidata"
          @set-artist-qid="onSetBackArtistQid"
          @mint-card="onMintCard"
          @set-document-qid="onSetDocumentQid"
          @build-collaborators="onBuildCollaborators"
        />
      </div>
    </template>

    <!-- Sticky save bar -->
    <Transition
      enter-active-class="transition-transform duration-200 ease-out"
      enter-from-class="translate-y-full"
      enter-to-class="translate-y-0"
      leave-active-class="transition-transform duration-150 ease-in"
      leave-from-class="translate-y-0"
      leave-to-class="translate-y-full"
    >
      <div
        v-if="isDirty && !loading"
        class="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 shadow-lg z-50"
      >
        <div class="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between">
          <span class="text-sm text-gray-600">
            You have unsaved changes
          </span>
          <div class="flex items-center gap-3">
            <span class="text-xs text-gray-400 hidden sm:inline">
              Ctrl/Cmd+S to save
            </span>
            <button
              :disabled="saving"
              class="px-5 py-2 text-sm font-medium bg-blue-600 text-white rounded-md
                     hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed
                     transition-colors flex items-center gap-2"
              @click="save"
            >
              <svg
                v-if="saving"
                class="animate-spin h-4 w-4"
                xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"
              >
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              {{ saving ? 'Saving...' : 'Save changes' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- Toast notification -->
    <Transition
      enter-active-class="transition-all duration-300 ease-out"
      enter-from-class="opacity-0 translate-y-2"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition-all duration-200 ease-in"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 translate-y-2"
    >
      <div
        v-if="toast.show"
        class="fixed bottom-20 right-6 z-50 px-4 py-3 rounded-lg shadow-lg text-sm font-medium max-w-xl whitespace-pre-line"
        :class="{
          'bg-green-600 text-white': toast.type === 'success',
          'bg-red-600 text-white': toast.type === 'error',
          'bg-amber-500 text-white': toast.type === 'warning'
        }"
      >
        {{ toast.message }}
      </div>
    </Transition>
  </div>
</template>
