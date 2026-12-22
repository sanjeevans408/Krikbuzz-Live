"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createKrikbuzzApp = createKrikbuzzApp;
const node_http_1 = __importDefault(require("node:http"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const db_js_1 = require("./db.js");
const auth_js_1 = require("./auth.js");
const pubsub_js_1 = require("./pubsub.js");
const wsHub_js_1 = require("./wsHub.js");
const simulator_js_1 = require("./simulator.js");
const auth_js_2 = require("./routes/auth.js");
const matches_js_1 = require("./routes/matches.js");
const predictions_js_1 = require("./routes/predictions.js");
const chat_js_1 = require("./routes/chat.js");
const ask_js_1 = require("./routes/ask.js");
function createKrikbuzzApp(options) {
    const db = (0, db_js_1.createDatabase)(options?.dbPath);
    (0, auth_js_1.seedUsers)(db);
    (0, simulator_js_1.seedDemoMatch)(db);
    const pubsub = (0, pubsub_js_1.createPubSub)(options?.redisUrl);
    const app = (0, express_1.default)();
    const server = node_http_1.default.createServer(app);
    const wsHub = new wsHub_js_1.WsHub(db, pubsub, server);
    const engine = new simulator_js_1.MatchEngine(db, wsHub);
    app.use((0, cors_1.default)());
    app.use(express_1.default.json({ limit: '256kb' }));
    app.get('/api/health', (_req, res) => {
        res.json({
            status: 'ok',
            pubsub: pubsub.mode,
            connections: wsHub.getConnectionCount(),
        });
    });
    app.use('/api/auth', (0, auth_js_2.createAuthRouter)(db));
    app.use('/api/matches', (0, matches_js_1.createMatchesRouter)(db, engine));
    app.use('/api/matches', (0, predictions_js_1.createPredictionsRouter)(db));
    app.use('/api/matches', (0, chat_js_1.createChatRouter)(db, wsHub));
    app.use('/api/matches', (0, ask_js_1.createAskRouter)(db));
    // Serve built React frontend if available
    const clientDist = node_path_1.default.resolve(process.cwd(), 'client', 'dist');
    if (node_fs_1.default.existsSync(clientDist)) {
        app.use(express_1.default.static(clientDist));
        app.get(/^\/(?!api|ws).*/, (_req, res) => {
            res.sendFile(node_path_1.default.join(clientDist, 'index.html'));
        });
    }
    // Error handler
    app.use((err, _req, res, _next) => {
        console.error('[Server Error]', err);
        res.status(500).json({ error: 'Internal server error' });
    });
    if (options?.startSimulator) {
        engine.startDemoLoop(options.simulatorIntervalMs);
    }
    const close = async () => {
        engine.stopDemoLoop();
        wsHub.close();
        await pubsub.close();
        await new Promise((resolve) => {
            server.close(() => resolve());
        });
        db.close();
    };
    return { app, server, db, pubsub, wsHub, engine, close };
}
