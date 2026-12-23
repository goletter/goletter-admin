import { useAppConfig } from '@vben/hooks';

import { baseRequestClient, requestClient } from '#/api/request';

import {
  ensureSecureSession,
  resetSecureSession,
  SECURE_CHANNEL_DEFAULT,
  SECURE_HEADER,
} from './secure-channel';

const { apiURL } = useAppConfig(import.meta.env, import.meta.env.PROD);

/** 换票接口（需登录 Authorization） */
const SSE_TICKET_URL = '/admin/sse/ticket';
/** SSE 长连接（用 ticket，不带 Authorization） */
const SSE_CONNECT_PATH = '/admin/sse/connect';

export interface SseOptions {
  /**
   * 要监听的业务事件名（对应后端 event()）
   * @default ['menu-badge', 'notification', 'message']
   */
  events?: string[];
  /** 收到事件回调（data 已 JSON.parse，失败则返回原始字符串） */
  onMessage?: (data: unknown, event: string) => void;
  onOpen?: () => void;
  onError?: (error: unknown) => void;
  /** ticket 失效 / 断线后是否重新换票连接，默认 true */
  autoReconnect?: boolean;
  /** 重连间隔 ms，默认 3000 */
  reconnectInterval?: number;
}

export interface SseConnection {
  close: () => void;
}

/** 菜单徽标推送 */
export interface SseMenuBadgeMessage {
  type?: 'menu-badge';
  path: string;
  count: number;
  badgeType?: 'dot' | 'normal';
  badgeVariants?: string;
}

/** 通知推送 */
export interface SseNotificationMessage {
  type?: 'notification';
  title: string;
  message?: string;
  avatar?: string;
  date?: string;
}

export type SseMessage = SseMenuBadgeMessage | SseNotificationMessage;

interface TicketResult {
  ticket?: string;
  ttl?: number;
  data?: { ticket?: string; ttl?: number };
}

interface SseStreamHandlers {
  onEvent: (event: string, data: string) => void;
  onOpen: () => void;
  onError: (error: unknown) => void;
}

interface SseStream {
  close: () => void;
}

function buildConnectUrl(ticket: string) {
  const base = apiURL.replace(/\/$/, '');
  const path = `${base}${SSE_CONNECT_PATH}`;
  const url = new URL(path, window.location.origin);
  url.searchParams.set('ticket', ticket);
  return url.toString();
}

function parseEventData(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function fetchTicket(): Promise<string> {
  const res = await requestClient.post<TicketResult>(SSE_TICKET_URL);
  const ticket = res?.ticket ?? res?.data?.ticket;
  if (!ticket) {
    throw new Error('获取 SSE ticket 失败：响应中无 ticket');
  }
  return ticket;
}

/**
 * 将 SSE 字节流拆成事件。兼容 \n / \r\n / \r，跨 chunk 保留未完成帧。
 */
function createSseParser(onEvent: (event: string, data: string) => void) {
  let buffer = '';
  let pendingCr = false;

  const flushFrame = (frame: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const rawLine of frame.split('\n')) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      const colon = rawLine.indexOf(':');
      const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
      let value = colon === -1 ? '' : rawLine.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'event' && value) {
        eventName = value;
      } else if (field === 'data') {
        dataLines.push(value);
      }
    }

    if (dataLines.length > 0) {
      onEvent(eventName, dataLines.join('\n'));
    }
  };

  return {
    push(chunk: string) {
      let text = pendingCr ? `\r${chunk}` : chunk;
      pendingCr = text.endsWith('\r');
      if (pendingCr) text = text.slice(0, -1);
      buffer += text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        flushFrame(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
      }
    },
  };
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = await response.clone().json();
    if (body && typeof body.message === 'string' && body.message) {
      return body.message;
    }
  } catch {
    // ignore non-JSON error bodies
  }
  return `SSE 连接失败（HTTP ${response.status}）`;
}

async function openSecureSseStream(
  url: string,
  handlers: SseStreamHandlers,
): Promise<SseStream> {
  const abort = new AbortController();
  let closed = false;

  const close = () => {
    closed = true;
    abort.abort();
  };

  const connectOnce = async (retried: boolean): Promise<Response> => {
    const session = await ensureSecureSession(baseRequestClient);
    const response = await fetch(url, {
      cache: 'no-store',
      headers: {
        Accept: 'text/event-stream',
        [SECURE_HEADER]: session.sid,
      },
      signal: abort.signal,
    });

    // 428 发生在 ticket 消费之前，可用同一张票重新握手后再连一次
    if (response.status === 428 && !retried) {
      resetSecureSession();
      return connectOnce(true);
    }

    return response;
  };

  void (async () => {
    try {
      const response = await connectOnce(false);
      if (closed) return;

      const contentType = response.headers.get('content-type') ?? '';
      if (!response.ok || !contentType.includes('text/event-stream')) {
        throw new Error(await readErrorMessage(response));
      }
      if (!response.body) {
        throw new Error('SSE 响应没有可读流');
      }

      handlers.onOpen();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser(handlers.onEvent);

      while (true) {
        const { done, value } = await reader.read();
        if (closed) return;
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }

      if (!closed) {
        handlers.onError(new Error('SSE 连接已关闭'));
      }
    } catch (error) {
      if (
        closed ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return;
      }
      handlers.onError(error);
    }
  })();

  return { close };
}

function openNativeSseStream(
  url: string,
  eventNames: string[],
  handlers: SseStreamHandlers,
): SseStream {
  const es = new EventSource(url);

  const handleEvent = (eventName: string) => (e: Event) => {
    handlers.onEvent(eventName, String((e as MessageEvent).data ?? ''));
  };
  const eventListeners = eventNames.map((name) => {
    const listener = handleEvent(name);
    es.addEventListener(name, listener);
    return { listener, name };
  });

  const onOpen = () => {
    handlers.onOpen();
  };
  const onError = () => {
    handlers.onError(new Error('SSE 连接异常'));
  };
  es.addEventListener('open', onOpen);
  es.addEventListener('error', onError);

  return {
    close() {
      for (const { listener, name } of eventListeners) {
        es.removeEventListener(name, listener);
      }
      es.removeEventListener('open', onOpen);
      es.removeEventListener('error', onError);
      es.close();
    },
  };
}

/**
 * 按 goletter/hyperf-sse 约定：
 * 1) POST /sse/ticket（Authorization）换短时 ticket
 * 2) GET /sse/connect?ticket= 建立长连接
 *
 * 原生 EventSource 不能自定义请求头。加密通道开启时改用 fetch，
 * 以便带上 X-SC-Session-Id，避免后端返回 428 Secure channel required。
 */
export function createSse(options: SseOptions = {}): SseConnection {
  const {
    events = ['menu-badge', 'notification', 'message'],
    onMessage,
    onOpen,
    onError,
    autoReconnect = true,
    reconnectInterval = 3000,
  } = options;

  let aborted = false;
  let stream: null | SseStream = null;
  let reconnectTimer: null | ReturnType<typeof setTimeout> = null;
  const eventNames = [...new Set(events)];
  const eventNameSet = new Set(eventNames);

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const disposeStream = () => {
    if (!stream) return;
    stream.close();
    stream = null;
  };

  const scheduleReconnect = () => {
    if (aborted || !autoReconnect || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, reconnectInterval);
  };

  const bindStream = (handlers: SseStreamHandlers): SseStreamHandlers => ({
    onOpen: handlers.onOpen,
    onError: handlers.onError,
    onEvent: (eventName, raw) => {
      if (eventName === 'server_close') {
        disposeStream();
        scheduleReconnect();
        return;
      }
      if (!eventNameSet.has(eventName)) return;
      handlers.onEvent(eventName, raw);
    },
  });

  const connect = async () => {
    if (aborted) return;

    clearReconnectTimer();
    disposeStream();

    try {
      const ticket = await fetchTicket();
      if (aborted) return;

      const url = buildConnectUrl(ticket);
      const handlers = bindStream({
        onOpen: () => {
          onOpen?.();
        },
        onError: (error) => {
          onError?.(error);
          disposeStream();
          scheduleReconnect();
        },
        onEvent: (eventName, raw) => {
          onMessage?.(parseEventData(raw), eventName);
        },
      });

      stream = SECURE_CHANNEL_DEFAULT
        ? await openSecureSseStream(url, handlers)
        : openNativeSseStream(url, [...eventNames, 'server_close'], handlers);
    } catch (error) {
      if (aborted) return;
      onError?.(error);
      scheduleReconnect();
    }
  };

  void connect();

  return {
    close() {
      aborted = true;
      clearReconnectTimer();
      disposeStream();
    },
  };
}
