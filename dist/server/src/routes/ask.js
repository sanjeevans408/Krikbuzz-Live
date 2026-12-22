"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createAskRouter = createAskRouter;
const express_1 = require("express");
const ai_js_1 = require("../ai.js");
function createAskRouter(db) {
    const router = (0, express_1.Router)();
    router.post('/:id/ask', async (req, res) => {
        const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
        if (!match) {
            res.status(404).json({ error: 'Match not found' });
            return;
        }
        const question = req.body?.question;
        if (typeof question !== 'string' || question.trim().length === 0) {
            res.status(400).json({ error: 'question is required' });
            return;
        }
        const cycleBalls = db
            .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
            .all(match.id, match.current_cycle);
        const answer = await (0, ai_js_1.answerMatchQuestion)(match, cycleBalls, question.trim());
        res.json({ answer });
    });
    return router;
}
