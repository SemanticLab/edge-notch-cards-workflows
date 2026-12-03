import { createRouter, createWebHistory } from 'vue-router'
import CardList from '../components/CardList.vue'
import CardDetail from '../components/CardDetail.vue'
import BackfillAdmin from '../components/BackfillAdmin.vue'

const routes = [
  { path: '/', name: 'CardList', component: CardList },
  { path: '/card/:id', name: 'CardDetail', component: CardDetail, props: true },
  // Not linked from the UI: one-off maintenance page
  { path: '/admin/backfill', name: 'BackfillAdmin', component: BackfillAdmin }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

export default router
