/**
 * 该文件可自行根据业务逻辑进行调整
 */
import type { RequestClientOptions } from '@vben/request';

import { useAppConfig } from '@vben/hooks';
import { preferences } from '@vben/preferences';
import {
  authenticateResponseInterceptor,
  defaultResponseInterceptor,
  errorMessageResponseInterceptor,
  RequestClient,
} from '@vben/request';
import { useAccessStore } from '@vben/stores';

import { message } from 'ant-design-vue';

import { useAuthStore } from '#/store';

import { refreshTokenApi } from './core';
import {
  ensureSecureSession,
  getSecureSession,
  isEncryptedBody,
  isSecureRequest,
  openPayload,
  resetSecureSession,
  SECURE_HEADER,
  sealPayload,
} from './secure-channel';

const { apiURL } = useAppConfig(import.meta.env, import.meta.env.PROD);

// 基础客户端：不挂业务拦截器，用于握手等底层请求，也用于加密会话 428 时的重放
export const baseRequestClient = new RequestClient({ baseURL: apiURL });

const BODY_METHODS = new Set(['DELETE', 'PATCH', 'POST', 'PUT']);

function createRequestClient(baseURL: string, options?: RequestClientOptions) {
  const client = new RequestClient({
    ...options,
    baseURL,
  });

  /**
   * 重新认证逻辑
   */
  async function doReAuthenticate() {
    console.warn('Access token or refresh token is invalid or expired. ');
    const accessStore = useAccessStore();
    const authStore = useAuthStore();
    accessStore.setAccessToken(null);
    if (
      preferences.app.loginExpiredMode === 'modal' &&
      accessStore.isAccessChecked
    ) {
      accessStore.setLoginExpired(true);
    } else {
      await authStore.logout();
    }
  }

  /**
   * 刷新token逻辑
   */
  async function doRefreshToken() {
    const accessStore = useAccessStore();
    const resp = await refreshTokenApi();
    const newToken = resp.data;
    accessStore.setAccessToken(newToken);
    return newToken;
  }

  function formatToken(token: null | string) {
    return token ? `Bearer ${token}` : null;
  }

  // 请求头处理
  client.addRequestInterceptor({
    fulfilled: async (config) => {
      const accessStore = useAccessStore();

      // config.headers.Authorization = formatToken(accessStore.accessToken);
      config.headers.Authorization = accessStore.accessToken;
      config.headers['Accept-Language'] = preferences.app.locale;

      // 加密通道：未开启则保持明文，不带 X-SC-Session-Id
      if (!isSecureRequest(config)) {
        return config;
      }

      const sc = await ensureSecureSession(baseRequestClient);
      config.headers[SECURE_HEADER] = sc.sid;

      const method = (config.method || 'GET').toUpperCase();
      const hasBody =
        BODY_METHODS.has(method) &&
        config.data !== undefined &&
        config.data !== null &&
        !(config.data instanceof FormData); // 文件上传后端不解密 multipart
      if (hasBody) {
        // 保留明文，428 重握手后可用新密钥重新加密
        Object.assign(config, { _scRawData: config.data });
        config.data = await sealPayload(config.data, sc);
      }

      return config;
    },
  });

  // 加密通道响应处理：解密 data；428 时重新握手并重放一次。
  // 必须注册在 defaultResponseInterceptor 之前，保证其拿到的是明文 data。
  client.addResponseInterceptor({
    fulfilled: async (response) => {
      const body = response.data;
      if (isEncryptedBody(body)) {
        const sc = getSecureSession();
        if (!sc) {
          throw new Error('安全通道会话已失效，请重试');
        }
        response.data = { ...body, data: await openPayload(body.data, sc) };
      }
      return response;
    },
    rejected: async (error) => {
      const config = error?.config;
      if (
        error?.response?.status !== 428 ||
        !config ||
        config._scRetried ||
        !isSecureRequest(config)
      ) {
        throw error;
      }

      // 会话过期或未握手：重新握手，用新密钥重放一次
      config._scRetried = true;
      resetSecureSession();
      const sc = await ensureSecureSession(baseRequestClient);
      config.headers[SECURE_HEADER] = sc.sid;
      if (config._scRawData !== undefined) {
        config.data = await sealPayload(config._scRawData, sc);
      }

      const retried = await baseRequestClient.request<any>(config.url, config);
      if (isEncryptedBody(retried?.data)) {
        retried.data = {
          ...retried.data,
          data: await openPayload(retried.data.data, sc),
        };
      }
      return retried;
    },
  });

  // 处理返回的响应数据格式
  client.addResponseInterceptor(
    defaultResponseInterceptor({
      codeField: 'code',
      dataField: 'data',
      successCode: 200,
    }),
  );

  // token过期的处理
  client.addResponseInterceptor(
    authenticateResponseInterceptor({
      client,
      doReAuthenticate,
      doRefreshToken,
      enableRefreshToken: preferences.app.enableRefreshToken,
      formatToken,
    }),
  );

  // 403 / 422：已登录则退出登录
  client.addResponseInterceptor({
    rejected: async (error) => {
      const status = error?.response?.status;
      if (status === 403 || status === 422) {
        const accessStore = useAccessStore();
        if (accessStore.accessToken) {
          accessStore.setAccessToken(null);
          const authStore = useAuthStore();
          await authStore.logout();
        }
      }
      throw error;
    },
  });

  // 通用的错误处理,如果没有进入上面的错误处理逻辑，就会进入这里
  client.addResponseInterceptor(
    errorMessageResponseInterceptor((msg: string, error) => {
      // 这里可以根据业务进行定制,你可以拿到 error 内的信息进行定制化处理，根据不同的 code 做不同的提示，而不是直接使用 message.error 提示 msg
      // 当前mock接口返回的错误字段是 error 或者 message
      const responseData = error?.response?.data ?? {};
      const errorMessage = responseData?.error ?? responseData?.message ?? '';
      // 如果没有错误信息，则会根据状态码进行提示
      message.error(errorMessage || msg);
    }),
  );

  return client;
}

export const requestClient = createRequestClient(apiURL, {
  responseReturn: 'body',
});
