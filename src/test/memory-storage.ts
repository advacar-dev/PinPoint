/**
 * Minimal in-memory implementation of the DOM `Storage` interface and jsdom
 * storage binding for Vitest.
 *
 * 1. **Node 25+ Web Storage vs. Vitest jsdom (`bindJsdomStorage`):** Node 25+
 *    exposes `localStorage` and `sessionStorage` on `globalThis` by default.
 *    Vitest's jsdom environment skips copying any `window` key that already
 *    exists on `globalThis` unless it is on Vitest's `KEYS` allowlist — and
 *    `Storage` is on that list while `localStorage` and `sessionStorage` are
 *    not. As a result, `globalThis.localStorage` stays on Node's getter (which
 *    emits `ExperimentalWarning: --localstorage-file` and returns `undefined`)
 *    and `globalThis.sessionStorage` stays on Node's native `Storage` instance
 *    rather than jsdom's `window.Storage`, breaking `Storage.prototype` spies.
 *    `bindJsdomStorage()` binds jsdom's own `localStorage` and `sessionStorage`
 *    from `globalThis.jsdom.window` directly onto `globalThis` without touching
 *    Node's `localStorage` getter.
 *
 * 2. **Opaque-origin fallback (`installMemoryStorageIfMissing`):** On some
 *    hosts jsdom itself surfaces `localStorage` as `undefined` or throws a
 *    `SecurityError` (PP-2s37). `installMemoryStorageIfMissing()` installs an
 *    in-memory `Storage` only when a working one is genuinely missing, so it
 *    never masks a real implementation.
 *
 * Backed by a `Map`, so `key(index)` follows insertion order — the guarantee
 * the spec gives.
 */
export function createMemoryStorage(): Storage {
  const store = new Map<string, string>();

  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
  };
}

function isUsableStorage(value: unknown): value is Storage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "getItem") === "function" &&
    typeof Reflect.get(value, "setItem") === "function" &&
    typeof Reflect.get(value, "removeItem") === "function" &&
    typeof Reflect.get(value, "clear") === "function"
  );
}

/**
 * Bind jsdom's own `localStorage` and `sessionStorage` onto `globalThis` when
 * running under Vitest's jsdom environment. Redefining via `Object.defineProperty`
 * avoids invoking Node 25+'s `globalThis.localStorage` getter (preventing the
 * `--localstorage-file` ExperimentalWarning) and ensures both storages inherit
 * from jsdom's `window.Storage.prototype`. If jsdom itself cannot expose a
 * usable storage (e.g. opaque-origin `SecurityError`), installs an in-memory
 * fallback so neither key falls back to Node's native implementation.
 */
export function bindJsdomStorage(): void {
  const jsdomInstance: unknown = Reflect.get(globalThis, "jsdom");
  if (typeof jsdomInstance !== "object" || jsdomInstance === null) {
    return;
  }
  const jsdomWindow: unknown = Reflect.get(jsdomInstance, "window");
  if (typeof jsdomWindow !== "object" || jsdomWindow === null) {
    return;
  }

  for (const key of ["localStorage", "sessionStorage"] as const) {
    let storage: unknown;
    try {
      storage = Reflect.get(jsdomWindow, key);
    } catch {
      storage = undefined;
    }
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: isUsableStorage(storage) ? storage : createMemoryStorage(),
    });
  }
}

/** Install a fallback only when the environment does not expose Web Storage. */
export function installMemoryStorageIfMissing(): void {
  for (const key of ["localStorage", "sessionStorage"] as const) {
    const hasStorage = ((): boolean => {
      try {
        return Reflect.get(globalThis, key) != null;
      } catch {
        return false;
      }
    })();

    if (!hasStorage) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: createMemoryStorage(),
      });
    }
  }
}
