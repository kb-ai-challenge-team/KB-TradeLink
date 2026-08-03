import { randomUUID } from "node:crypto";

import type { StreamEvent, StreamEventName } from "@/lib/tradegraph/types";

type Listener = (event: StreamEvent) => void;

class TradeGraphEventBus {
  private listeners = new Set<Listener>();
  private history: StreamEvent[] = [];

  publish(event: StreamEventName, data: Record<string, unknown>): StreamEvent {
    const item: StreamEvent = {
      id: randomUUID(),
      event,
      at: new Date().toISOString(),
      data,
    };
    this.history.push(item);
    if (this.history.length > 100) this.history.shift();
    for (const listener of this.listeners) listener(item);
    return item;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  recent(limit = 20): StreamEvent[] {
    return this.history.slice(-limit);
  }

  after(lastEventId: string, limit = 100): StreamEvent[] {
    const index = this.history.findIndex((event) => event.id === lastEventId);
    // 프로세스 재시작 등으로 cursor를 찾지 못하면 보유한 최근 window를 재전송한다.
    // 이벤트 자체는 UUID idempotency key를 가져 클라이언트가 중복 제거할 수 있다.
    return (index >= 0 ? this.history.slice(index + 1) : this.history).slice(-limit);
  }
}

const globalKey = Symbol.for("kb-tradelink.tradegraph.event-bus");
type GlobalWithBus = typeof globalThis & { [globalKey]?: TradeGraphEventBus };
const globalBus = globalThis as GlobalWithBus;

export const tradeGraphEventBus =
  globalBus[globalKey] ?? (globalBus[globalKey] = new TradeGraphEventBus());
