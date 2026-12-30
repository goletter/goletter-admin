import { baseRequestClient, requestClient } from '#/api/request';
import {
  ensureSecureSession,
  SECURE_CHANNEL_DEFAULT,
  secureConfig,
} from '#/api/secure-channel';

export namespace AuthApi {
  /** 登录接口参数 */
  export interface LoginParams {
    password?: string;
    username?: string;
  }

  /** 登录接口返回值 */
  export interface LoginResult {
    token: string;
  }

  export interface RefreshTokenResult {
    data: string;
    status: number;
  }
}

/**
 * 登录
 */
export async function loginApi(data: AuthApi.LoginParams) {
  // 登录走明文（HTTPS），成功后再握手建立加密通道
  const res = await requestClient.post(
    '/operations/auth/login',
    data,
    secureConfig(false),
  );
  if (res.data?.token && SECURE_CHANNEL_DEFAULT) {
    await ensureSecureSession(baseRequestClient, res.data.token);
  }
  return res.data; // 这样直接返回 { token: ... }
}

/**
 * 刷新accessToken
 */
export async function refreshTokenApi() {
  return baseRequestClient.post<AuthApi.RefreshTokenResult>('/operations/auth/refresh', {
    withCredentials: true,
  });
}

/**
 * 退出登录
 */
export async function logoutApi() {
  return baseRequestClient.post('/operations/auth/logout', {
    withCredentials: true,
  });
}

/**
 * 获取用户权限码
 */
export async function getPermissionApi() {
  return requestClient.get<any>('/operations/permissions/code');
}
