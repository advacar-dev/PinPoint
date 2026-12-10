import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bindJsdomStorage,
  createMemoryStorage,
  installMemoryStorageIfMissing,
} from "~/test/memory-storage";

describe("createMemoryStorage", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it("starts empty", () => {
    expect(storage.length).toBe(0);
    expect(storage.getItem("missing")).toBeNull();
    expect(storage.key(0)).toBeNull();
  });

  it("stores and reads back values", () => {
    storage.setItem("draft", "hello");
    expect(storage.getItem("draft")).toBe("hello");
    expect(storage.length).toBe(1);
  });

  it("overwrites an existing key without growing length", () => {
    storage.setItem("draft", "one");
    storage.setItem("draft", "two");
    expect(storage.getItem("draft")).toBe("two");
    expect(storage.length).toBe(1);
  });

  it("removes a single key", () => {
    storage.setItem("a", "1");
    storage.setItem("b", "2");
    storage.removeItem("a");
    expect(storage.getItem("a")).toBeNull();
    expect(storage.getItem("b")).toBe("2");
    expect(storage.length).toBe(1);
  });

  it("clears every key", () => {
    storage.setItem("a", "1");
    storage.setItem("b", "2");
    storage.clear();
    expect(storage.length).toBe(0);
    expect(storage.getItem("a")).toBeNull();
    expect(storage.getItem("b")).toBeNull();
  });

  it("exposes keys by insertion order", () => {
    storage.setItem("first", "1");
    storage.setItem("second", "2");
    expect(storage.key(0)).toBe("first");
    expect(storage.key(1)).toBe("second");
    expect(storage.key(2)).toBeNull();
  });
});

describe("installMemoryStorageIfMissing", () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );
  const originalSessionStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage"
  );

  afterEach(() => {
    for (const [key, descriptor] of [
      ["localStorage", originalLocalStorage],
      ["sessionStorage", originalSessionStorage],
    ] as const) {
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, descriptor);
      }
    }
  });

  it("installs usable storage when localStorage is missing", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: undefined,
    });

    installMemoryStorageIfMissing();

    expect(globalThis.localStorage).toBeDefined();
    globalThis.localStorage.setItem("draft", "saved");
    expect(globalThis.localStorage.getItem("draft")).toBe("saved");
    globalThis.localStorage.clear();
    expect(globalThis.localStorage.length).toBe(0);
  });

  it("installs usable storage when the localStorage getter throws", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get(): never {
        throw new DOMException("Storage is disabled", "SecurityError");
      },
    });

    expect(installMemoryStorageIfMissing).not.toThrow();
    globalThis.localStorage.setItem("draft", "saved");
    expect(globalThis.localStorage.getItem("draft")).toBe("saved");
  });

  it("installs usable storage when sessionStorage is missing", () => {
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: undefined,
    });

    installMemoryStorageIfMissing();

    expect(globalThis.sessionStorage).toBeDefined();
    globalThis.sessionStorage.setItem("return", "/m");
    expect(globalThis.sessionStorage.getItem("return")).toBe("/m");
  });

  it("preserves storage already supplied by the environment", () => {
    const suppliedStorage = createMemoryStorage();
    suppliedStorage.setItem("existing", "kept");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: suppliedStorage,
    });

    installMemoryStorageIfMissing();

    expect(globalThis.localStorage).toBe(suppliedStorage);
    expect(globalThis.localStorage.getItem("existing")).toBe("kept");
  });
});

describe("bindJsdomStorage", () => {
  const originalJsdom = Object.getOwnPropertyDescriptor(globalThis, "jsdom");
  const originalLocalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );
  const originalSessionStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage"
  );

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, descriptor] of [
      ["jsdom", originalJsdom],
      ["localStorage", originalLocalStorage],
      ["sessionStorage", originalSessionStorage],
    ] as const) {
      if (descriptor === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, descriptor);
      }
    }
  });

  it("binds jsdom localStorage and sessionStorage without triggering existing global getters", () => {
    const jsdomLocal = createMemoryStorage();
    const jsdomSession = createMemoryStorage();
    const nodeLocalGetter = vi.fn(() => undefined);
    const nodeSessionGetter = vi.fn(() => undefined);

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: nodeLocalGetter,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get: nodeSessionGetter,
    });
    Object.defineProperty(globalThis, "jsdom", {
      configurable: true,
      writable: true,
      value: {
        window: {
          localStorage: jsdomLocal,
          sessionStorage: jsdomSession,
        },
      },
    });

    bindJsdomStorage();

    expect(nodeLocalGetter).not.toHaveBeenCalled();
    expect(nodeSessionGetter).not.toHaveBeenCalled();
    expect(globalThis.localStorage).toBe(jsdomLocal);
    expect(globalThis.sessionStorage).toBe(jsdomSession);
  });

  it("installs in-memory fallback for both storages when jsdom.window getters throw (opaque origin)", () => {
    const staleNodeSession = createMemoryStorage();
    staleNodeSession.setItem("leaked", "node");
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      writable: true,
      value: staleNodeSession,
    });
    Object.defineProperty(globalThis, "jsdom", {
      configurable: true,
      writable: true,
      value: {
        window: {
          get localStorage(): never {
            throw new DOMException("Opaque origin", "SecurityError");
          },
          get sessionStorage(): never {
            throw new DOMException("Opaque origin", "SecurityError");
          },
        },
      },
    });

    expect(bindJsdomStorage).not.toThrow();
    expect(globalThis.sessionStorage).not.toBe(staleNodeSession);
    globalThis.localStorage.setItem("draft", "ok");
    globalThis.sessionStorage.setItem("return", "/m");
    expect(globalThis.localStorage.getItem("draft")).toBe("ok");
    expect(globalThis.sessionStorage.getItem("return")).toBe("/m");
  });

  it("wires live jsdom localStorage and sessionStorage to window.Storage.prototype", () => {
    expect(window.localStorage).toBeInstanceOf(Storage);
    expect(window.sessionStorage).toBeInstanceOf(Storage);

    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });

    expect(() => window.localStorage.getItem("k")).toThrow("blocked");
    expect(() => window.sessionStorage.getItem("k")).toThrow("blocked");
    expect(getItem).toHaveBeenCalledTimes(2);
  });
});
