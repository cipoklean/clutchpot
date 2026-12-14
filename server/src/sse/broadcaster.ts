import type { Response } from "express";

interface SseClient {
  id: string;
  challengeId: string;
  res: Response;
  heartbeatTimer: NodeJS.Timeout;
}

export class SseBroadcaster {
  private readonly clientsByChallenge = new Map<string, Set<SseClient>>();
  private nextClientId = 1;
  private readonly heartbeatIntervalMs: number;

  constructor(heartbeatIntervalMs = 15_000) {
    this.heartbeatIntervalMs = heartbeatIntervalMs;
  }

  subscribe(challengeId: string, res: Response, initialSnapshot: unknown): () => void {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }

    const clientId = `sse_${this.nextClientId++}`;
    const heartbeatTimer = setInterval(() => {
      this.writeEvent(res, "heartbeat", { ts: Date.now(), challengeId });
    }, this.heartbeatIntervalMs);
    heartbeatTimer.unref();

    const client: SseClient = {
      id: clientId,
      challengeId,
      res,
      heartbeatTimer,
    };

    let set = this.clientsByChallenge.get(challengeId);
    if (!set) {
      set = new Set();
      this.clientsByChallenge.set(challengeId, set);
    }
    set.add(client);

    // Send immediate snapshot on connect
    this.writeEvent(res, "snapshot", initialSnapshot);

    const cleanup = () => {
      clearInterval(client.heartbeatTimer);
      const bucket = this.clientsByChallenge.get(challengeId);
      if (bucket) {
        bucket.delete(client);
        if (bucket.size === 0) {
          this.clientsByChallenge.delete(challengeId);
        }
      }
    };

    res.on("close", cleanup);
    res.on("error", cleanup);
    return cleanup;
  }

  broadcast(challengeId: string, eventName: string, payload: unknown): void {
    const bucket = this.clientsByChallenge.get(challengeId);
    if (!bucket || bucket.size === 0) return;

    for (const client of Array.from(bucket)) {
      try {
        this.writeEvent(client.res, eventName, payload);
      } catch {
        clearInterval(client.heartbeatTimer);
        bucket.delete(client);
      }
    }
  }

  getSubscriberCount(challengeId?: string): number {
    if (challengeId) {
      return this.clientsByChallenge.get(challengeId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.clientsByChallenge.values()) {
      total += set.size;
    }
    return total;
  }

  closeAll(): void {
    for (const bucket of this.clientsByChallenge.values()) {
      for (const client of bucket) {
        clearInterval(client.heartbeatTimer);
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
    }
    this.clientsByChallenge.clear();
  }

  private writeEvent(res: Response, eventName: string, data: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}
