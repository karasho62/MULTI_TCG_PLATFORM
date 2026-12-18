import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

let reducedMotion = false;

export function setReducedMotion(value: boolean): void {
  reducedMotion = value;
}

if (typeof window !== "undefined") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn((query: string): MediaQueryList => {
      const matches = query.includes("prefers-reduced-motion")
        ? reducedMotion
        : false;
      return {
        matches,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      };
    }),
  });
}

if (typeof HTMLElement !== "undefined") {
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    writable: true,
    configurable: true,
    value: function getClientRects(this: HTMLElement): DOMRectList {
      const hidden = !this.isConnected || Boolean(this.closest("[hidden]"));
      const disabled = Boolean((this as HTMLButtonElement).disabled);
      if (hidden || disabled) {
        return Object.assign([], {
          item: () => null,
        }) as unknown as DOMRectList;
      }
      const rect = {
        x: 0,
        y: 0,
        width: 100,
        height: 24,
        top: 0,
        right: 100,
        bottom: 24,
        left: 0,
        toJSON: () => ({}),
      } as DOMRect;
      return Object.assign([rect], {
        item: (index: number) => (index === 0 ? rect : null),
      }) as unknown as DOMRectList;
    },
  });
}

if (typeof Element !== "undefined") {
  Element.prototype.scrollIntoView = vi.fn();
}

if (typeof window !== "undefined") {
  let hasWorkingStorage = false;
  try {
    hasWorkingStorage =
      typeof window.localStorage !== "undefined" &&
      typeof window.localStorage.setItem === "function";
  } catch {
    hasWorkingStorage = false;
  }
  if (!hasWorkingStorage) {
    const store = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
    };
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      writable: true,
      value: memoryStorage,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: memoryStorage,
    });
  }
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  reducedMotion = false;
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.clear();
  }
});
