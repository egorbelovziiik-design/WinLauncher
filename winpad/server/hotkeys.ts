// Global hotkeys for the standalone WinPad.exe (Win32 RegisterHotKey via FFI).
// Works even when Discord / a game is focused. Degrades gracefully to "no hotkeys"
// when not on Windows or when FFI is unavailable — the app itself keeps working.

// eslint-disable-next-line @typescript-eslint/no-var-requires
import { dlopen, ptr } from 'bun:ffi';

const MOD_ALT = 0x0001;
const MOD_CONTROL = 0x0002;
const MOD_SHIFT = 0x0004;
const MOD_WIN = 0x0008;
const MOD_NOREPEAT = 0x4000;
const WM_HOTKEY = 0x0312;
const PM_REMOVE = 0x0001;
const MSG_SIZE = 64; // x64 MSG = 48 bytes, padded

const NAMED_VK: Record<string, number> = {
  SPACE: 0x20, BACKSPACE: 0x08, TAB: 0x09, ENTER: 0x0d, RETURN: 0x0d,
  INSERT: 0x2d, DELETE: 0x2e, UP: 0x26, DOWN: 0x28, LEFT: 0x25, RIGHT: 0x27,
  HOME: 0x24, END: 0x23, PAGEUP: 0x21, PAGEDOWN: 0x22,
  MINUS: 0xbd, '-': 0xbd, EQUAL: 0xbb, '=': 0xbb,
  COMMA: 0xbc, ',': 0xbc, PERIOD: 0xbe, '.': 0xbe, SLASH: 0xbf, '/': 0xbf,
  BACKSLASH: 0xdc, '\\': 0xdc, SEMICOLON: 0xba, ';': 0xba,
  QUOTE: 0xde, "'": 0xde, BRACKETLEFT: 0xdb, '[': 0xdb, BRACKETRIGHT: 0xdd, ']': 0xdd,
  BACKQUOTE: 0xc0, '`': 0xc0,
};

function vkFor(token: string): number | null {
  const t = token.trim().toUpperCase();
  if (/^[A-Z]$/.test(t)) return t.charCodeAt(0);
  if (/^[0-9]$/.test(t)) return 0x30 + Number(t);
  const num = /^NUM([0-9])$/.exec(t);
  if (num) return 0x60 + Number(num[1]);
  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(t);
  if (fn) return 0x6f + Number(fn[1]);
  return NAMED_VK[t] ?? null;
}

export function parseAccelerator(acc: string): { modifiers: number; vk: number } | null {
  if (!acc) return null;
  const parts = acc.split('+').map((p) => p.trim()).filter(Boolean);
  let modifiers = MOD_NOREPEAT;
  let vk: number | null = null;
  for (const part of parts) {
    const p = part.toLowerCase();
    if (p === 'commandorcontrol' || p === 'ctrl' || p === 'control' || p === 'cmdorctrl' || p === 'command') modifiers |= MOD_CONTROL;
    else if (p === 'alt' || p === 'option') modifiers |= MOD_ALT;
    else if (p === 'shift') modifiers |= MOD_SHIFT;
    else if (p === 'super' || p === 'meta' || p === 'win') modifiers |= MOD_WIN;
    else vk = vkFor(part);
  }
  if (vk === null) return null;
  // Без модификатора и не F-клавиша — слишком опасно вешать глобально
  if (modifiers === MOD_NOREPEAT && !(vk >= 0x70 && vk <= 0x87)) return null;
  return { modifiers, vk };
}

export interface HotkeySpec { accelerator: string; owner: string; onFire: () => void }

export class HotkeyManager {
  available = false;
  private lib: any = null;
  private timer: any = null;
  private handlers = new Map<number, () => void>();
  private conflicts: { owner: string; accelerator: string; error: string }[] = [];
  private msgBuf = new Uint8Array(MSG_SIZE);
  private nextId = 1;

  init(): boolean {
    if (process.platform !== 'win32') return false;
    try {
      this.lib = dlopen('user32.dll', {
        RegisterHotKey: { args: ['u64', 'i32', 'u32', 'u32'], returns: 'bool' },
        UnregisterHotKey: { args: ['u64', 'i32'], returns: 'bool' },
        PeekMessageW: { args: ['ptr', 'u64', 'u32', 'u32', 'u32'], returns: 'bool' },
      });
      this.available = true;
    } catch {
      this.available = false;
    }
    return this.available;
  }

  registerAll(specs: HotkeySpec[]) {
    this.unregisterAll();
    this.conflicts = [];
    if (!this.available) return;
    const used = new Set<number>();
    for (const spec of specs) {
      const parsed = parseAccelerator(spec.accelerator);
      if (!parsed) { this.conflicts.push({ owner: spec.owner, accelerator: spec.accelerator, error: 'bad-accelerator' }); continue; }
      const key = parsed.modifiers * 1024 + parsed.vk;
      if (used.has(key)) { this.conflicts.push({ owner: spec.owner, accelerator: spec.accelerator, error: 'duplicate' }); continue; }
      used.add(key);
      const id = this.nextId++;
      try {
        const ok = this.lib.symbols.RegisterHotKey(0n, id, parsed.modifiers, parsed.vk);
        if (ok) this.handlers.set(id, spec.onFire);
        else this.conflicts.push({ owner: spec.owner, accelerator: spec.accelerator, error: 'unavailable' });
      } catch (err) {
        this.conflicts.push({ owner: spec.owner, accelerator: spec.accelerator, error: String(err) });
      }
    }
    this.ensurePolling();
  }

  private ensurePolling() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.lib) return;
      try {
        for (let guard = 0; guard < 128; guard++) {
          this.msgBuf.fill(0);
          const got = this.lib.symbols.PeekMessageW(ptr(this.msgBuf), 0n, 0, 0, PM_REMOVE);
          if (!got) break;
          const view = new DataView(this.msgBuf.buffer, this.msgBuf.byteOffset, this.msgBuf.byteLength);
          const message = view.getUint32(8, true);
          if (message === WM_HOTKEY) {
            const id = Number(view.getBigUint64(16, true));
            const fire = this.handlers.get(id);
            if (fire) { try { fire(); } catch { /* ignore */ } }
          }
        }
      } catch { /* keep polling */ }
    }, 20);
    if (typeof this.timer?.unref === 'function') this.timer.unref();
  }

  unregisterAll() {
    if (this.lib) {
      for (const id of this.handlers.keys()) {
        try { this.lib.symbols.UnregisterHotKey(0n, id); } catch { /* ignore */ }
      }
    }
    this.handlers.clear();
  }

  getConflicts() { return this.conflicts; }
}
