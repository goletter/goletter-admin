import type { RouteRecordRaw } from 'vue-router';

const routes: RouteRecordRaw[] = [
  {
    meta: {
      icon: 'lucide:monitor',
      title: 'page.dashboard.workspace',
      hideInBreadcrumb: true,
      hideInTab: false,
    },
    name: 'CustomerWorkspace',
    path: '/workspace',
    component: () => import('#/views/workspace.vue'),
  },
];

export default routes;
