/// <reference lib="webworker" />
/**
 * Dedicated Worker hosting the Windows Win32 system tray icon and message loop.
 * Runs off the main thread so blocking `GetMessageW` calls never stall the HTTP server.
 */

import { dlopen, FFIType, JSCallback, ptr, type Pointer } from 'bun:ffi';

const WM_DESTROY = 0x0002;
const WM_CLOSE = 0x0010;
const WM_COMMAND = 0x0111;
const WM_APP = 0x8000;
const WM_TRAY_CALLBACK = WM_APP + 1;

const WM_LBUTTONUP = 0x0202;
const WM_LBUTTONDBLCLK = 0x0203;
const WM_RBUTTONUP = 0x0205;

const NIM_ADD = 0x00000000;
const NIM_DELETE = 0x00000002;
const NIF_MESSAGE = 0x00000001;
const NIF_ICON = 0x00000002;
const NIF_TIP = 0x00000004;

const MF_STRING = 0x00000000;
const MF_SEPARATOR = 0x00000800;
const TPM_RIGHTBUTTON = 0x0002;
const TPM_NONOTIFY = 0x0080;
const TPM_RETURNCMD = 0x0100;

const CMD_OPEN_CONSOLE = 1001;
const CMD_OPEN_DATA = 1002;
const CMD_EXIT = 1003;

const IDI_APPLICATION = 32512;
const SM_CXSMICON = 49;
const SM_CYSMICON = 50;
const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4n;
const NOTIFYICONDATAW_SIZE = 976;
const WNDCLASSEXW_SIZE = 80;
const MSG_SIZE = 48;

export interface TrayWorkerInitMessage {
  type: 'init';
  tooltip: string;
  execPath: string;
  labels: {
    openConsole: string;
    openDataDir: string;
    exit: string;
  };
  /** When true, skips Shell_NotifyIconW so automated tests can exercise the loop headlessly. */
  dryRun?: boolean;
}

export type TrayWorkerOutgoingMessage =
  | { type: 'ready'; hwnd: string }
  | { type: 'closed' }
  | { type: 'action'; action: 'open_console' | 'open_data' | 'exit' }
  | { type: 'error'; message: string };

function encodeWideString(text: string): Uint8Array {
  const buf = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < text.length; i += 1) {
    view.setUint16(i * 2, text.charCodeAt(i), true);
  }
  return buf;
}

function writeWideFixed(
  target: DataView,
  byteOffset: number,
  text: string,
  maxChars: number,
): void {
  const len = Math.min(text.length, maxChars - 1);
  for (let i = 0; i < len; i += 1) {
    target.setUint16(byteOffset + i * 2, text.charCodeAt(i), true);
  }
  target.setUint16(byteOffset + len * 2, 0, true);
}

function toBigIntPtr(value: Pointer | number | bigint | null): bigint {
  if (value === null) return 0n;
  if (typeof value === 'bigint') return value;
  return BigInt(value);
}

function emit(message: TrayWorkerOutgoingMessage): void {
  self.postMessage(message);
}

function runTrayLoop(init: TrayWorkerInitMessage): void {
  const user32 = dlopen('user32.dll', {
    RegisterClassExW: { args: [FFIType.ptr], returns: FFIType.u16 },
    UnregisterClassW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    RegisterWindowMessageW: { args: [FFIType.ptr], returns: FFIType.u32 },
    CreateWindowExW: {
      args: [
        FFIType.u32,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.u32,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.ptr,
      ],
      returns: FFIType.ptr,
    },
    DestroyWindow: { args: [FFIType.ptr], returns: FFIType.i32 },
    DefWindowProcW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64],
      returns: FFIType.i64,
    },
    GetMessageW: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u32],
      returns: FFIType.i32,
    },
    TranslateMessage: { args: [FFIType.ptr], returns: FFIType.i32 },
    DispatchMessageW: { args: [FFIType.ptr], returns: FFIType.i64 },
    PostQuitMessage: { args: [FFIType.i32], returns: FFIType.void },
    LoadIconW: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.ptr },
    CreatePopupMenu: { args: [], returns: FFIType.ptr },
    AppendMenuW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
    DestroyMenu: { args: [FFIType.ptr], returns: FFIType.i32 },
    TrackPopupMenu: {
      args: [
        FFIType.ptr,
        FFIType.u32,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.ptr,
        FFIType.ptr,
      ],
      returns: FFIType.i32,
    },
    GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
    SetForegroundWindow: { args: [FFIType.ptr], returns: FFIType.i32 },
    DestroyIcon: { args: [FFIType.ptr], returns: FFIType.i32 },
    SetProcessDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i32 },
    SetThreadDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i64 },
    GetDpiForSystem: { args: [], returns: FFIType.u32 },
    GetSystemMetricsForDpi: { args: [FFIType.i32, FFIType.u32], returns: FFIType.i32 },
    PrivateExtractIconsW: {
      args: [
        FFIType.ptr,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.ptr,
        FFIType.ptr,
        FFIType.u32,
        FFIType.u32,
      ],
      returns: FFIType.u32,
    },
  });

  // Enable Per-Monitor V2 DPI awareness so tray menus and icon sizing stay crisp on HiDPI displays.
  user32.symbols.SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  user32.symbols.SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  const shell32 = dlopen('shell32.dll', {
    Shell_NotifyIconW: { args: [FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    ExtractIconExW: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.u32],
      returns: FFIType.u32,
    },
  });

  const kernel32 = dlopen('kernel32.dll', {
    GetModuleHandleW: { args: [FFIType.ptr], returns: FFIType.ptr },
  });

  const hInstance = kernel32.symbols.GetModuleHandleW(null);
  const classNameBuf = encodeWideString(`MessageGatewayTray_${process.pid}_${Date.now()}`);
  const titleBuf = encodeWideString(init.tooltip);
  const taskbarCreatedMsgName = encodeWideString('TaskbarCreated');
  const openConsoleLabel = encodeWideString(init.labels.openConsole);
  const openDataLabel = encodeWideString(init.labels.openDataDir);
  const exitLabel = encodeWideString(init.labels.exit);

  const wmTaskbarCreated = user32.symbols.RegisterWindowMessageW(ptr(taskbarCreatedMsgName));

  // Extract the small icon embedded in the executable via --windows-icon, falling back to OS icon.
  let hIcon: Pointer | null = null;
  let ownsIcon = false;
  if (!init.dryRun) {
    const execPathBuf = encodeWideString(init.execPath);
    const dpi = user32.symbols.GetDpiForSystem() || 96;
    const iconWidth = user32.symbols.GetSystemMetricsForDpi(SM_CXSMICON, dpi) || 16;
    const iconHeight = user32.symbols.GetSystemMetricsForDpi(SM_CYSMICON, dpi) || 16;
    const iconBuf = new BigUint64Array(1);
    const idBuf = new Uint32Array(1);
    const privateExtracted = user32.symbols.PrivateExtractIconsW(
      ptr(execPathBuf),
      0,
      iconWidth,
      iconHeight,
      ptr(iconBuf),
      ptr(idBuf),
      1,
      0,
    );
    if (privateExtracted > 0 && iconBuf[0] !== undefined && iconBuf[0] !== 0n) {
      hIcon = Number(iconBuf[0]) as unknown as Pointer;
      ownsIcon = true;
    }
    if (!hIcon) {
      const smallIconBuf = new BigUint64Array(1);
      const extracted = shell32.symbols.ExtractIconExW(
        ptr(execPathBuf),
        0,
        null,
        ptr(smallIconBuf),
        1,
      );
      if (extracted > 0 && smallIconBuf[0] !== undefined && smallIconBuf[0] !== 0n) {
        hIcon = Number(smallIconBuf[0]) as unknown as Pointer;
        ownsIcon = true;
      }
    }
    if (!hIcon) {
      const loaded = user32.symbols.LoadIconW(null, IDI_APPLICATION);
      hIcon = typeof loaded === 'bigint' ? (Number(loaded) as Pointer) : loaded;
    }
  }

  const notifyDataBuf = new ArrayBuffer(NOTIFYICONDATAW_SIZE);
  const notifyDataView = new DataView(notifyDataBuf);
  let trayAdded = false;

  const populateAndAddTray = (hwnd: Pointer | null): void => {
    if (init.dryRun || !hwnd) return;
    notifyDataView.setUint32(0, NOTIFYICONDATAW_SIZE, true);
    notifyDataView.setBigUint64(8, toBigIntPtr(hwnd), true);
    notifyDataView.setUint32(16, 1, true); // uID
    notifyDataView.setUint32(20, NIF_MESSAGE | NIF_ICON | NIF_TIP, true);
    notifyDataView.setUint32(24, WM_TRAY_CALLBACK, true);
    notifyDataView.setBigUint64(32, toBigIntPtr(hIcon), true);
    writeWideFixed(notifyDataView, 40, init.tooltip, 128);
    trayAdded = shell32.symbols.Shell_NotifyIconW(NIM_ADD, ptr(notifyDataBuf)) !== 0;
  };

  const removeTray = (): void => {
    if (!trayAdded) return;
    shell32.symbols.Shell_NotifyIconW(NIM_DELETE, ptr(notifyDataBuf));
    trayAdded = false;
  };

  const showContextMenu = (hwnd: Pointer | null): void => {
    if (!hwnd) return;
    const menu = user32.symbols.CreatePopupMenu();
    if (!menu) return;
    try {
      user32.symbols.AppendMenuW(menu, MF_STRING, BigInt(CMD_OPEN_CONSOLE), ptr(openConsoleLabel));
      user32.symbols.AppendMenuW(menu, MF_STRING, BigInt(CMD_OPEN_DATA), ptr(openDataLabel));
      user32.symbols.AppendMenuW(menu, MF_SEPARATOR, 0n, null);
      user32.symbols.AppendMenuW(menu, MF_STRING, BigInt(CMD_EXIT), ptr(exitLabel));

      const pointBuf = new Int32Array(2);
      user32.symbols.GetCursorPos(ptr(pointBuf));
      user32.symbols.SetForegroundWindow(hwnd);
      const selected = user32.symbols.TrackPopupMenu(
        menu,
        TPM_RIGHTBUTTON | TPM_NONOTIFY | TPM_RETURNCMD,
        pointBuf[0] ?? 0,
        pointBuf[1] ?? 0,
        0,
        hwnd,
        null,
      );
      if (selected === CMD_OPEN_CONSOLE) emit({ type: 'action', action: 'open_console' });
      else if (selected === CMD_OPEN_DATA) emit({ type: 'action', action: 'open_data' });
      else if (selected === CMD_EXIT) emit({ type: 'action', action: 'exit' });
    } finally {
      user32.symbols.DestroyMenu(menu);
    }
  };

  const wndProc = new JSCallback(
    (hwnd: Pointer | null, msg: number, wParam: bigint, lParam: bigint): bigint => {
      if (msg === WM_TRAY_CALLBACK) {
        const eventCode = Number(lParam & 0xffffn);
        if (eventCode === WM_LBUTTONUP || eventCode === WM_LBUTTONDBLCLK) {
          emit({ type: 'action', action: 'open_console' });
          return 0n;
        }
        if (eventCode === WM_RBUTTONUP) {
          showContextMenu(hwnd);
          return 0n;
        }
        return 0n;
      }
      if (wmTaskbarCreated !== 0 && msg === wmTaskbarCreated) {
        populateAndAddTray(hwnd);
        return 0n;
      }
      if (msg === WM_COMMAND) {
        const cmd = Number(wParam & 0xffffn);
        if (cmd === CMD_OPEN_CONSOLE) emit({ type: 'action', action: 'open_console' });
        else if (cmd === CMD_OPEN_DATA) emit({ type: 'action', action: 'open_data' });
        else if (cmd === CMD_EXIT) emit({ type: 'action', action: 'exit' });
        return 0n;
      }
      if (msg === WM_CLOSE) {
        removeTray();
        user32.symbols.DestroyWindow(hwnd);
        return 0n;
      }
      if (msg === WM_DESTROY) {
        removeTray();
        user32.symbols.PostQuitMessage(0);
        return 0n;
      }
      return user32.symbols.DefWindowProcW(hwnd, msg, wParam, lParam);
    },
    {
      args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64],
      returns: FFIType.i64,
    },
  );

  const wcBuf = new ArrayBuffer(WNDCLASSEXW_SIZE);
  const wcView = new DataView(wcBuf);
  wcView.setUint32(0, WNDCLASSEXW_SIZE, true);
  wcView.setBigUint64(8, toBigIntPtr(wndProc.ptr), true);
  wcView.setBigUint64(24, toBigIntPtr(hInstance), true);
  wcView.setBigUint64(64, toBigIntPtr(ptr(classNameBuf)), true);

  const atom = user32.symbols.RegisterClassExW(ptr(wcBuf));
  if (atom === 0) {
    wndProc.close();
    throw new Error('RegisterClassExW failed for system tray window');
  }

  const hwnd = user32.symbols.CreateWindowExW(
    0,
    ptr(classNameBuf),
    ptr(titleBuf),
    0,
    0,
    0,
    0,
    0,
    null,
    null,
    hInstance,
    null,
  );
  if (!hwnd) {
    user32.symbols.UnregisterClassW(ptr(classNameBuf), hInstance);
    wndProc.close();
    throw new Error('CreateWindowExW failed for system tray window');
  }

  const trayHwnd = typeof hwnd === 'bigint' ? (Number(hwnd) as Pointer) : hwnd;
  populateAndAddTray(trayHwnd);
  emit({ type: 'ready', hwnd: toBigIntPtr(hwnd).toString() });

  const msgBuf = new ArrayBuffer(MSG_SIZE);
  try {
    while (user32.symbols.GetMessageW(ptr(msgBuf), null, 0, 0) > 0) {
      user32.symbols.TranslateMessage(ptr(msgBuf));
      user32.symbols.DispatchMessageW(ptr(msgBuf));
    }
  } finally {
    removeTray();
    if (ownsIcon && hIcon) {
      user32.symbols.DestroyIcon(hIcon);
    }
    user32.symbols.UnregisterClassW(ptr(classNameBuf), hInstance);
    wndProc.close();
    user32.close();
    shell32.close();
    kernel32.close();
    emit({ type: 'closed' });
  }
}

let started = false;
self.onmessage = (event: MessageEvent<TrayWorkerInitMessage>) => {
  if (started || event.data.type !== 'init') return;
  started = true;
  try {
    runTrayLoop(event.data);
  } catch (err) {
    emit({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
