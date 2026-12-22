"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const app_js_1 = require("./app.js");
const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const START_SIMULATOR = process.env.DISABLE_SIMULATOR !== 'true';
const instance = (0, app_js_1.createKrikbuzzApp)({
    startSimulator: START_SIMULATOR,
});
instance.server.listen(PORT, () => {
    console.log(`Krikbuzz Live server listening on http://localhost:${PORT} (pubsub: ${instance.pubsub.mode})`);
});
process.on('SIGINT', () => {
    void instance.close().then(() => process.exit(0));
});
process.on('SIGTERM', () => {
    void instance.close().then(() => process.exit(0));
});
