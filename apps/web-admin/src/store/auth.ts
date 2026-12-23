import type { Recordable, UserInfo } from '@vben/types';

import { ref } from 'vue';
import { useRouter } from 'vue-router';

import { LOGIN_PATH } from '@vben/constants';
import { preferences } from '@vben/preferences';
import { resetAllStores, useAccessStore, useUserStore } from '@vben/stores';

import { notification } from 'ant-design-vue';
import { defineStore } from 'pinia';

import { getPermissionApi, getUserInfoApi, loginApi, logoutApi } from '#/api';
import { resetSecureSession } from '#/api/secure-channel';
import { $t } from '#/locales';

export const useAuthStore = defineStore('auth', () => {
  const accessStore = useAccessStore();
  const userStore = useUserStore();
  const router = useRouter();

  const loginLoading = ref(false);

  /**
   * 异步处理登录操作
   * Asynchronously handle the login process
   * @param params 登录表单数据
   */
  async function authLogin(
    params: Recordable<any>,
    onSuccess?: () => Promise<void> | void,
  ) {
    // 异步处理用户登录操作并获取 accessToken
    let userInfo: null | UserInfo = null;
    try {
      loginLoading.value = true;

      // 新一次登录前丢弃旧会话，避免复用上一个用户绑定的 sid（后端会返回 403）
      resetSecureSession();

      const res = await loginApi({
        username: params.username,
        password: params.password,
      });

      // 如果成功获取到 accessToken
      if (res.token) {
        accessStore.setAccessToken(res.token);

        // 获取用户信息并存储到 accessStore 中
        const [fetchUserInfoResult] = await Promise.all([fetchUserInfo()]);

        userInfo = fetchUserInfoResult;
        const permsRes = await getPermissionApi();
        accessStore.setAccessCodes(permsRes.data);
        userInfo.roles = permsRes.data || [];
        userStore.setUserInfo(userInfo);
        // Fetch permissions from backend and set access codes
        // accessStore.setAccessCodes(
        //   userInfo.menuIds.map((num: number) => `${num}`),
        // );
        if (accessStore.loginExpired) {
          accessStore.setLoginExpired(false);
        } else {
          onSuccess
            ? await onSuccess?.()
            : await router.push(
                userInfo.homePath || preferences.app.defaultHomePath,
              );
        }

        if (userInfo?.realName) {
          notification.success({
            description: `${$t('authentication.loginSuccessDesc')}:${userInfo?.realName}`,
            duration: 3,
            message: $t('authentication.loginSuccess'),
          });
        }
      }
    } finally {
      loginLoading.value = false;
    }

    return {
      userInfo,
    };
  }

  async function logout(redirect: boolean = true) {
    try {
      await logoutApi();
    } catch {
      // 不做任何处理
    }
    resetSecureSession();
    resetAllStores();
    accessStore.setLoginExpired(false);

    // 回登录页带上当前路由地址
    await router.replace({
      path: LOGIN_PATH,
      query: redirect
        ? {
            redirect: encodeURIComponent(router.currentRoute.value.fullPath),
          }
        : {},
    });
  }

  async function fetchUserInfo() {
    let userInfo: null | UserInfo = null;
    userInfo = await getUserInfoApi();
    userInfo.realName = userInfo.data.realname;
    const permsRes = await getPermissionApi();
    accessStore.setAccessCodes(permsRes.data);
    userInfo.roles = permsRes.data || [];
    userStore.setUserInfo(userInfo);
    return userInfo;
  }

  function $reset() {
    loginLoading.value = false;
  }

  return {
    $reset,
    authLogin,
    fetchUserInfo,
    loginLoading,
    logout,
  };
});
