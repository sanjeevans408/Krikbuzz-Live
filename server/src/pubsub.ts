import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

export interface PubSubAdapter {
  readonly mode: 'memory' | 'redis';
  publish(channel: string, payload: string): Promise<void>;
  subscribe(channel: string, handler: (payload: string) => void): Promise<void>;
  close(): Promise<void>;
}

class MemoryPubSub implements PubSubAdapter {
  readonly mode = 'memory' as const;
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  async publish(channel: string, payload: string): Promise<void> {
    this.emitter.emit(channel, payload);
  }

  async subscribe(channel: string, handler: (payload: string) => void): Promise<void> {
    this.emitter.on(channel, handler);
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

class RedisPubSub implements PubSubAdapter {
  readonly mode = 'redis' as const;
  private pub: Redis;
  private sub: Redis;
  private handlers = new Map<string, Set<(payload: string) => void>>();

  constructor(redisUrl: string) {
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });

    this.sub.on('message', (channel: string, message: string) => {
      const set = this.handlers.get(channel);
      if (!set) return;
      for (const fn of set) {
        fn(message);
      }
    });
  }

  async publish(channel: string, payload: string): Promise<void> {
    await this.pub.publish(channel, payload);
  }

  async subscribe(channel: string, handler: (payload: string) => void): Promise<void> {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      await this.sub.subscribe(channel);
      this.handlers.set(channel, set);
    }
    set.add(handler);
  }

  async close(): Promise<void> {
    await Promise.all([this.pub.quit(), this.sub.quit()]);
    this.handlers.clear();
  }
}

export function createPubSub(redisUrl = process.env.REDIS_URL): PubSubAdapter {
  if (redisUrl && redisUrl.trim().length > 0) {
    return new RedisPubSub(redisUrl.trim());
  }
  return new MemoryPubSub();
}
