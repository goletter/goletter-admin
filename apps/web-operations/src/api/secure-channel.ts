/**
 * 会话级加密通道（对接 goletter-api 的 goletter/hyperf-secure）
 *
 * 流程：登录成功后握手拿 RSA 公钥 → 用 RSA-OAEP(SHA-1) 包裹两把 AES-256 密钥 → 换取 sid
 * → 带 X-SC-Session-Id 的请求体用 AES-256-GCM(AAD=sid) 加密，响应 data 用 resKey 解密。
 * 登录接口本身不走加密通道。
 *
 * 开关：
 * - 全局默认由环境变量 VITE_SECURE_CHANNEL 决定（未设置或非 'true' 时默认关闭）
 * - 单个请求可通过 secureConfig(true / false) 覆盖
 */
import type { RequestClient, RequestClientConfig } from '@vben/request';

import { useAccessStore } from '@vben/stores';

/** 全局默认是否加密；未显式指定 secure 的请求跟随此值 */
export const SECURE_CHANNEL_DEFAULT =
  import.meta.env.VITE_SECURE_CHANNEL === 'true';

export const SECURE_HEADER = 'X-SC-Session-Id';

/** 带 secure 开关的请求配置 */
export type SecureRequestConfig = RequestClientConfig & { secure?: boolean };

/**
 * 生成单次请求的加密开关配置
 * @example requestClient.post('/operations/xxx', data, secureConfig(true))
 */
export function secureConfig(enabled = true): SecureRequestConfig {
  return { secure: enabled };
}

/** 判断某个请求是否启用加密通道：显式 secure 优先，否则跟随全局默认 */
export function isSecureRequest(config: object): boolean {
  const flag = (config as { secure?: unknown }).secure;
  return typeof flag === 'boolean' ? flag : SECURE_CHANNEL_DEFAULT;
}

export interface SecureSession {
  /** AAD，即 sid 的 UTF-8 字节 */
  aad: Uint8Array;
  /** 用于加密请求体 */
  reqKey: CryptoKey;
  /** 用于解密响应 data */
  resKey: CryptoKey;
  sid: string;
}

/** 加密报文结构：{ iv, ct }，均为 Base64 */
export interface EncryptedPayload {
  ct: string;
  iv: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let session: null | SecureSession = null;
let pending: null | Promise<SecureSession> = null;
// 每次 reset 自增，用于丢弃 reset 之前发起的握手结果
let generation = 0;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x80_00;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 解包 goletter-api 的 { code, message, data } 响应 */
function unwrapBody(res: any): any {
  return res?.data?.data ?? res?.data ?? {};
}

/** 当前会话（未握手时为 null） */
export function getSecureSession(): null | SecureSession {
  return session;
}

/** 清空会话：退出登录、重新登录、收到 428 时调用 */
export function resetSecureSession() {
  session = null;
  pending = null;
  generation += 1;
}

async function createSecureSession(
  baseClient: RequestClient,
  accessToken: string,
): Promise<SecureSession> {
  const { subtle } = globalThis.crypto;
  const headers = { Authorization: accessToken };

  // 1. 握手：获取服务端 RSA 公钥
  const handshakeRes = await baseClient.post<any>(
    '/operations/channel/handshake',
    undefined,
    { headers },
  );
  const { key_id: keyId, public_key: publicKey } = unwrapBody(handshakeRes);
  if (!keyId || !publicKey) {
    throw new Error('安全通道握手失败');
  }

  // 2. 生成两把互不相同的 32 字节密钥，并用 RSA-OAEP(SHA-1) 包裹
  const rsaPublicKey = await subtle.importKey(
    'spki',
    base64ToBytes(publicKey),
    { hash: 'SHA-1', name: 'RSA-OAEP' },
    false,
    ['encrypt'],
  );
  const reqRaw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const resRaw = globalThis.crypto.getRandomValues(new Uint8Array(32));

  const wrap = async (raw: Uint8Array) =>
    bytesToBase64(
      new Uint8Array(
        await subtle.encrypt({ name: 'RSA-OAEP' }, rsaPublicKey, raw),
      ),
    );

  // 3. 交换密钥，换取 sid
  const exchangeRes = await baseClient.post<any>(
    '/operations/channel/exchange',
    {
      key_id: keyId,
      req_key: await wrap(reqRaw),
      res_key: await wrap(resRaw),
    },
    { headers },
  );
  const sid: string | undefined = unwrapBody(exchangeRes).sid;
  if (!sid) {
    throw new Error('安全通道密钥交换失败');
  }

  // 4. 导入为不可导出的 CryptoKey，原始密钥不再暴露
  const [reqKey, resKey] = await Promise.all([
    subtle.importKey('raw', reqRaw, 'AES-GCM', false, ['encrypt']),
    subtle.importKey('raw', resRaw, 'AES-GCM', false, ['decrypt']),
  ]);

  return { aad: encoder.encode(sid), reqKey, resKey, sid };
}

/**
 * 获取可用会话；没有则握手。并发调用共享同一次握手。
 * @param baseClient 不带业务拦截器的基础客户端（baseRequestClient），避免递归进入加密拦截器
 * @param accessToken 登录时传入尚未写入 store 的新令牌，重新握手时使用当前令牌
 */
export async function ensureSecureSession(
  baseClient: RequestClient,
  accessToken?: string,
): Promise<SecureSession> {
  if (session) return session;
  if (pending) return pending;

  const token = accessToken ?? useAccessStore().accessToken;
  if (!token) {
    throw new Error('建立安全通道需要登录凭证');
  }

  const gen = generation;
  const task = createSecureSession(baseClient, token).then((created) => {
    if (gen === generation) {
      session = created;
    }
    return created;
  });
  pending = task;

  try {
    return await task;
  } finally {
    if (pending === task) {
      pending = null;
    }
  }
}

/** 加密请求体为 { iv, ct }（AES-256-GCM，AAD=sid） */
export async function sealPayload(
  data: unknown,
  current: SecureSession,
): Promise<EncryptedPayload> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await globalThis.crypto.subtle.encrypt(
    { additionalData: current.aad, iv, name: 'AES-GCM' },
    current.reqKey,
    encoder.encode(JSON.stringify(data)),
  );
  return {
    ct: bytesToBase64(new Uint8Array(ct)),
    iv: bytesToBase64(iv),
  };
}

/** 解密 { iv, ct } 为原始 data（AES-256-GCM，AAD=sid） */
export async function openPayload<T = any>(
  payload: EncryptedPayload,
  current: SecureSession,
): Promise<T> {
  const pt = await globalThis.crypto.subtle.decrypt(
    {
      additionalData: current.aad,
      iv: base64ToBytes(payload.iv),
      name: 'AES-GCM',
    },
    current.resKey,
    base64ToBytes(payload.ct),
  );
  return JSON.parse(decoder.decode(pt)) as T;
}

/** 响应是否为加密报文：encrypted === true 且 data 为 { iv, ct } */
export function isEncryptedBody(body: any): boolean {
  return (
    !!body &&
    typeof body === 'object' &&
    body.encrypted === true &&
    typeof body.data?.iv === 'string' &&
    typeof body.data?.ct === 'string'
  );
}
