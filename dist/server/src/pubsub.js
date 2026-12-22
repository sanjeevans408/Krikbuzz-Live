"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPubSub = createPubSub;
const node_events_1 = require("node:events");
const ioredis_1 = require("ioredis");
class MemoryPubSub {
    mode = 'memory';
    emitter = new node_events_1.EventEmitter();
    constructor() {
        this.emitter.setMaxListeners(100);
    }
    async publish(channel, payload) {
        this.emitter.emit(channel, payload);
    }
    async subscribe(channel, handler) {
        this.emitter.on(channel, handler);
    }
    async close() {
        this.emitter.removeAllListeners();
    }
}
class RedisPubSub {
    mode = 'redis';
    pub;
    sub;
    handlers = new Map();
    constructor(redisUrl) {
        this.pub = new ioredis_1.Redis(redisUrl, { maxRetriesPerRequest: 3 });
        this.sub = new ioredis_1.Redis(redisUrl, { maxRetriesPerRequest: 3 });
        this.sub.on('message', (channel, message) => {
            const set = this.handlers.get(channel);
            if (!set)
                return;
            for (const fn of set) {
                fn(message);
            }
        });
    }
    async publish(channel, payload) {
        await this.pub.publish(channel, payload);
    }
    async subscribe(channel, handler) {
        let set = this.handlers.get(channel);
        if (!set) {
            set = new Set();
            this.handlers.set(channel, set);
            await this.sub.subscribe(channel);
        }
        set.add(handler);
    }
    async close() {
        await Promise.all([this.pub.quit(), this.sub.quit()]);
        this.handlers.clear();
    }
}
function createPubSub(redisUrl = process.env.REDIS_URL) {
    if (redisUrl && redisUrl.trim().length > 0) {
        return new RedisPubSub(redisUrl.trim());
    }
    return new MemoryPubSub();
}
