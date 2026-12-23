/**
 * Host controller for the Windows system tray Worker (`tray-windows-worker.ts`).
 */

import { dlopen, FFIType, ptr } from 'bun:ffi';
import { normalizeBasePath, withBasePath } from '@mg/shared';
import type { TrayWorkerInitMessage, TrayWorkerOutgoingMessage } from './tray-windows-worker';

const WM_CLOSE = 0x0010;

export interface WindowsTrayHandle {
  readonly ready: Promise<void>;
  readonly closed: Promise<void>;
  stop(): void;
}

export interface StartWindowsTrayOptions {
  tooltip: string;
  onOpenConsole: () => void;
  onOpenDataDir: () => void;
  onExit: () => void;
  onError?: (error: Error) => void;
  dryRun?: boolean;
}

function resolveTrayWorkerUrl(): URL {
  if (Bun.isStandaloneExecutable) {
    return new URL('./tray-windows-worker.ts', import.meta.url);
  }
  if (import.meta.url.endsWith('.js')) {
    return new URL('./tray-windows-worker.js', import.meta.url);
  }
  return new URL('./tray-windows-worker.ts', import.meta.url);
}

function postCloseMessage(hwndAddress: string): void {
  const numeric = BigInt(hwndAddress);
  if (numeric === 0n) return;
  const user32 = dlopen('user32.dll', {
    PostMessageW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64],
      returns: FFIType.i32,
    },
  });
  try {
    user32.symbols.PostMessageW(numeric, WM_CLOSE, 0n, 0n);
  } finally {
    user32.close();
  }
}

/**
 * Starts the native Windows system tray icon on a dedicated Worker thread.
 * Returns `null` when invoked outside Windows.
 */
export function startWindowsTray(options: StartWindowsTrayOptions): WindowsTrayHandle | null {
  if (process.platform !== 'win32') return null;

  const worker = new Worker(resolveTrayWorkerUrl());
  const readyDeferred = Promise.withResolvers<void>();
  const closedDeferred = Promise.withResolvers<void>();
  let hwndAddress: string | null = null;
  let stopped = false;

  const markClosed = () => {
    readyDeferred.resolve();
    closedDeferred.resolve();
  };

  worker.onmessage = (event: MessageEvent<TrayWorkerOutgoingMessage>) => {
    const msg = event.data;
    if (msg.type === 'ready') {
      hwndAddress = msg.hwnd;
      readyDeferred.resolve();
      return;
    }
    if (msg.type === 'closed') {
      markClosed();
      return;
    }
    if (msg.type === 'action') {
      if (msg.action === 'open_console') options.onOpenConsole();
      else if (msg.action === 'open_data') options.onOpenDataDir();
      else if (msg.action === 'exit') options.onExit();
      return;
    }
    if (msg.type === 'error') {
      options.onError?.(new Error(msg.message));
      markClosed();
    }
  };

  worker.onerror = (event) => {
    options.onError?.(event.error instanceof Error ? event.error : new Error(event.message));
    markClosed();
  };

  const initMessage: TrayWorkerInitMessage = {
    type: 'init',
    tooltip: options.tooltip,
    execPath: process.execPath,
    labels: {
      openConsole: '打开控制台',
      openDataDir: '打开数据目录',
      exit: '退出 Message Gateway',
    },
    ...(options.dryRun ? { dryRun: true } : {}),
  };
  worker.postMessage(initMessage);

  return {
    ready: readyDeferred.promise,
    closed: closedDeferred.promise,
    stop() {
      if (stopped) return;
      stopped = true;
      if (hwndAddress) {
        try {
          postCloseMessage(hwndAddress);
        } catch {
          worker.terminate();
          markClosed();
          return;
        }
        const fallback = setTimeout(() => {
          worker.terminate();
          markClosed();
        }, 1000);
        fallback.unref?.();
        return;
      }
      worker.terminate();
      markClosed();
    },
  };
}

/**
 * Probes whether an already-running Message Gateway admin listener is answering on `url`.
 * Used on double-click so launching a second instance opens the browser instead of failing silently.
 */
export async function isExistingInstanceRunning(adminUrl: string): Promise<boolean> {
  try {
    const parsed = new URL(adminUrl);
    const basePath = normalizeBasePath(parsed.pathname);
    const healthUrl = `${parsed.origin}${withBasePath('/api/health', basePath)}`;
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return false;
    const payload = (await res.json()) as { ok?: unknown; service?: unknown };
    return payload.ok === true && payload.service === 'webhook-hub';
  } catch {
    return false;
  }
}

function encodeWideString(text: string): Uint8Array {
  const buf = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < text.length; i += 1) {
    view.setUint16(i * 2, text.charCodeAt(i), true);
  }
  return buf;
}

/** Shows a native Windows error dialog for fatal startup failures when running without a console. */
export function showWindowsErrorDialog(title: string, message: string): void {
  if (process.platform !== 'win32') return;
  const user32 = dlopen('user32.dll', {
    SetProcessDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i32 },
    MessageBoxW: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  });
  try {
    user32.symbols.SetProcessDpiAwarenessContext(-4n);
    const textBuf = encodeWideString(message);
    const titleBuf = encodeWideString(title);
    user32.symbols.MessageBoxW(
      null,
      ptr(textBuf),
      ptr(titleBuf),
      0x00000010 /* MB_OK | MB_ICONERROR */,
    );
  } finally {
    user32.close();
  }
}
