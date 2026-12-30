import type { RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  {
    name: 'OperationsWorkspace',
    path: '/workspace',
    component: () => import('#/views/workspace.vue'),
    meta: {
      icon: 'lucide:monitor',
      title: 'page.dashboard.workspace',
      affixTab: true,
      hideInBreadcrumb: true,
    },
  },
];

export default routes;
