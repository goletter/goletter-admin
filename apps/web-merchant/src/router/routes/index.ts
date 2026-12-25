import type { RouteRecordRaw } from 'vue-router';

import { traverseTreeValues } from '@vben/utils';

import { $t } from '#/locales';

import { coreRoutes, fallbackNotFoundRoute } from './core';

export const routes = [...coreRoutes, fallbackNotFoundRoute];
export const coreRouteNames = traverseTreeValues(coreRoutes, (route) => route.name);
export const accessRoutes: RouteRecordRaw[] = [
  {
    name: 'MerchantWorkspace',
    path: '/workspace',
    component: () => import('#/views/workspace.vue'),
    meta: { title: $t('page.dashboard.workspace'), icon: 'lucide:store', affixTab: true },
  },
];
