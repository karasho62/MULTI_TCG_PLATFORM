type Listener = (event: MessageEvent<string> | Event) => void;

export class MockEventSource {
  static instances: MockEventSource[] = [];

  readonly url: string;
  readyState = 1;
  onerror: ((this: EventSource, ev: Event) => unknown) | null = null;
  onopen: ((this: EventSource, ev: Event) => unknown) | null = null;
  closed = false;

  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(url: string | URL) {
    this.url = String(url);
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    for (const listener of this.listeners.get(event.type) ?? []) {
      listener(event);
    }
    return true;
  }

  emit(type: string, payload: unknown): void {
    const data =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    const event = new MessageEvent<string>(type, { data });
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  triggerError(): void {
    const event = new Event("error");
    if (this.onerror) {
      this.onerror.call(this as unknown as EventSource, event);
    }
    for (const listener of this.listeners.get("error") ?? []) {
      listener(event);
    }
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
}

export function installMockEventSource(): () => void {
  MockEventSource.instances = [];
  const original = globalThis.EventSource;
  Object.defineProperty(globalThis, "EventSource", {
    writable: true,
    configurable: true,
    value: MockEventSource,
  });
  return () => {
    MockEventSource.instances = [];
    Object.defineProperty(globalThis, "EventSource", {
      writable: true,
      configurable: true,
      value: original,
    });
  };
}
