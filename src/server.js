import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { getAiConfig, testAgentConnection } from './services/aiService.js';
import { orchestrator } from './services/orchestrator.js';
import { officeDb } from './db/database.js';

const app = express();
const PORT = Number(process.env.PORT || 4000);

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  const ai = getAiConfig();
  res.json({
    ok: true,
    aiProvider: ai.provider,
    model: ai.model,
    db: `sqlite (${officeDb.dbPath})`,
  });
});

app.get('/api/state', (_req, res) => {
  res.json(orchestrator.getPublicState());
});

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const unsubscribe = orchestrator.subscribe(res);
  req.on('close', () => {
    unsubscribe();
  });
});

app.post('/api/tasks', (req, res) => {
  const { title, sourceRoomId, tag, summary } = req.body || {};
  if (!title || !sourceRoomId) {
    return res.status(400).json({ error: 'Thiếu title hoặc sourceRoomId' });
  }
  const task = orchestrator.createAndRunTask({ title, sourceRoomId, tag, summary });
  return res.status(201).json({ task, state: orchestrator.getPublicState() });
});

app.get('/api/tasks/:id/logs', (req, res) => {
  const logs = orchestrator.getTaskLogs(req.params.id);
  res.json({ taskId: req.params.id, logs });
});

app.post('/api/tasks/:id/approve', (req, res) => {
  const state = orchestrator.approveTask(req.params.id);
  res.json(state);
});

app.post('/api/tasks/:id/return', (req, res) => {
  const { feedback } = req.body || {};
  const state = orchestrator.returnAndRerunTask(req.params.id, feedback);
  if (!state) {
    return res.status(404).json({ error: 'Không tìm thấy task' });
  }
  return res.json(state);
});

app.post('/api/simulation/toggle', (_req, res) => {
  res.json(orchestrator.toggleRunning());
});

app.post('/api/simulation/reset', (_req, res) => {
  res.json(orchestrator.resetSample());
});

app.post('/api/agents', (req, res) => {
  const { name, role, roomId, systemPrompt, model, provider, apiKey, baseUrl } = req.body || {};
  if (!name || !roomId) {
    return res.status(400).json({ error: 'Thiếu name hoặc roomId' });
  }
  const agent = orchestrator.addAgent({
    name,
    role,
    roomId,
    systemPrompt,
    model,
    provider,
    apiKey,
    baseUrl,
  });
  return res.status(201).json({ agent, state: orchestrator.getPublicState() });
});

app.post('/api/agents/test', async (req, res) => {
  try {
    const result = await testAgentConnection(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/agents/:id', (req, res) => {
  const state = orchestrator.removeAgent(req.params.id);
  res.json(state);
});

app.listen(PORT, '0.0.0.0', () => {
  const ai = getAiConfig();
  console.log(`Routine Office BE đang chạy tại http://0.0.0.0:${PORT}`);
  console.log(`AI Mode: ${ai.provider} (model: ${ai.model})`);
  console.log(`SQLite DB: ${officeDb.dbPath}`);
});
