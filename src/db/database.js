import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createInitialDbState } from '../data/initialState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const DB_FILE = path.join(DATA_DIR, 'routine.db');
const LEGACY_JSON = path.join(DATA_DIR, 'db.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    short_code TEXT NOT NULL,
    color TEXT NOT NULL,
    floor_color TEXT NOT NULL,
    badge_type TEXT,
    is_command INTEGER NOT NULL DEFAULT 0,
    is_qa INTEGER NOT NULL DEFAULT 0,
    is_recreation INTEGER NOT NULL DEFAULT 0,
    is_shared INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    bounds_json TEXT NOT NULL,
    furniture TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    initials TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    room_id TEXT NOT NULL,
    home_room_id TEXT NOT NULL,
    target_room_id TEXT,
    color TEXT NOT NULL,
    status TEXT NOT NULL,
    bubble TEXT,
    seat_index INTEGER NOT NULL DEFAULT 0,
    system_prompt TEXT,
    model TEXT,
    provider TEXT NOT NULL DEFAULT 'system',
    api_key TEXT,
    base_url TEXT,
    is_custom INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    tag TEXT,
    source_room_id TEXT NOT NULL,
    assigned_room_id TEXT NOT NULL,
    status TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    output TEXT,
    qa_note TEXT,
    ai_provider TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS task_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    agent_id TEXT,
    agent_name TEXT,
    action TEXT NOT NULL,
    feedback TEXT,
    output_snapshot TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS office_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Safe column migrations for existing routine.db
const agentCols = db.prepare('PRAGMA table_info(agents)').all().map((c) => c.name);
if (!agentCols.includes('system_prompt')) {
  db.exec('ALTER TABLE agents ADD COLUMN system_prompt TEXT;');
}
if (!agentCols.includes('model')) {
  db.exec('ALTER TABLE agents ADD COLUMN model TEXT;');
}
if (!agentCols.includes('is_custom')) {
  db.exec('ALTER TABLE agents ADD COLUMN is_custom INTEGER NOT NULL DEFAULT 0;');
}
if (!agentCols.includes('provider')) {
  db.exec("ALTER TABLE agents ADD COLUMN provider TEXT NOT NULL DEFAULT 'system';");
}
if (!agentCols.includes('api_key')) {
  db.exec('ALTER TABLE agents ADD COLUMN api_key TEXT;');
}
if (!agentCols.includes('base_url')) {
  db.exec('ALTER TABLE agents ADD COLUMN base_url TEXT;');
}

function nowTime() {
  return new Date().toLocaleTimeString('vi-VN', { hour12: false });
}

function seedState(state) {
  const insertRoom = db.prepare(`
    INSERT INTO rooms (
      id, name, short_code, color, floor_color, badge_type,
      is_command, is_qa, is_recreation, is_shared,
      description, bounds_json, furniture, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAgent = db.prepare(`
    INSERT INTO agents (
      id, initials, name, role, room_id, home_room_id, target_room_id,
      color, status, bubble, seat_index, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertTask = db.prepare(`
    INSERT INTO tasks (
      id, title, tag, source_room_id, assigned_room_id, status, progress,
      summary, output, qa_note, ai_provider, created_at, updated_at, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertSetting = db.prepare(`
    INSERT INTO office_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM task_logs; DELETE FROM tasks; DELETE FROM agents; DELETE FROM rooms;');

    state.rooms.forEach((r, idx) => {
      insertRoom.run(
        r.id,
        r.name,
        r.shortCode,
        r.color,
        r.floorColor,
        r.badgeType || null,
        r.isCommand ? 1 : 0,
        r.isQA ? 1 : 0,
        r.isRecreation ? 1 : 0,
        r.isShared ? 1 : 0,
        r.description || '',
        JSON.stringify(r.bounds),
        r.furniture || 'desks',
        idx
      );
    });

    state.agents.forEach((a, idx) => {
      insertAgent.run(
        a.id,
        a.initials,
        a.name,
        a.role,
        a.roomId,
        a.homeRoomId,
        a.targetRoomId || null,
        a.color,
        a.status,
        a.bubble || null,
        a.seatIndex ?? 0,
        idx
      );
    });

    const ts = state.lastUpdated || nowTime();
    state.tasks.forEach((t, idx) => {
      insertTask.run(
        t.id,
        t.title,
        t.tag || null,
        t.sourceRoomId,
        t.assignedRoomId || 'cx',
        t.status,
        t.progress ?? 0,
        t.summary || null,
        t.output || null,
        t.qaNote || null,
        t.aiProvider || null,
        t.createdAt || ts,
        ts,
        idx
      );
    });

    upsertSetting.run('is_running', state.isRunning ? '1' : '0');
    upsertSetting.run('last_updated', ts);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Initial seed or migrate from legacy db.json
const roomCount = db.prepare('SELECT COUNT(*) AS c FROM rooms').get().c;
if (roomCount === 0) {
  let initial = null;
  if (fs.existsSync(LEGACY_JSON)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(LEGACY_JSON, 'utf-8'));
      if (parsed && Array.isArray(parsed.rooms) && Array.isArray(parsed.agents)) {
        initial = parsed;
      }
    } catch {
      initial = null;
    }
  }
  seedState(initial || createInitialDbState());
}

export const officeDb = {
  dbPath: DB_FILE,

  getFullState() {
    const roomRows = db.prepare('SELECT * FROM rooms ORDER BY sort_order ASC').all();
    const agentRows = db.prepare('SELECT * FROM agents ORDER BY sort_order ASC').all();
    const taskRows = db
      .prepare('SELECT * FROM tasks ORDER BY sort_order ASC, rowid DESC')
      .all();

    const isRunningRow = db
      .prepare("SELECT value FROM office_settings WHERE key = 'is_running'")
      .get();
    const lastUpdatedRow = db
      .prepare("SELECT value FROM office_settings WHERE key = 'last_updated'")
      .get();

    return {
      rooms: roomRows.map((r) => ({
        id: r.id,
        name: r.name,
        shortCode: r.short_code,
        color: r.color,
        floorColor: r.floor_color,
        badgeType: r.badge_type,
        isCommand: Boolean(r.is_command),
        isQA: Boolean(r.is_qa),
        isRecreation: Boolean(r.is_recreation),
        isShared: Boolean(r.is_shared),
        description: r.description,
        bounds: JSON.parse(r.bounds_json),
        furniture: r.furniture,
      })),
      agents: agentRows.map((a) => ({
        id: a.id,
        initials: a.initials,
        name: a.name,
        role: a.role,
        roomId: a.room_id,
        homeRoomId: a.home_room_id,
        targetRoomId: a.target_room_id,
        color: a.color,
        status: a.status,
        bubble: a.bubble,
        seatIndex: a.seat_index,
        systemPrompt: a.system_prompt || null,
        model: a.model || null,
        provider: a.provider || 'system',
        baseUrl: a.base_url || null,
        hasApiKey: Boolean(a.api_key),
        isCustom: Boolean(a.is_custom),
      })),
      tasks: taskRows.map((t) => ({
        id: t.id,
        title: t.title,
        tag: t.tag,
        sourceRoomId: t.source_room_id,
        assignedRoomId: t.assigned_room_id,
        status: t.status,
        progress: t.progress,
        summary: t.summary,
        output: t.output,
        qaNote: t.qa_note,
        aiProvider: t.ai_provider,
        createdAt: t.created_at,
        updatedAt: t.updated_at,
      })),
      isRunning: isRunningRow ? isRunningRow.value === '1' : true,
      lastUpdated: lastUpdatedRow ? lastUpdatedRow.value : nowTime(),
    };
  },

  resetSample() {
    seedState(createInitialDbState());
    return this.getFullState();
  },

  setSetting(key, value) {
    db.prepare(
      `INSERT INTO office_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(key, String(value));
  },

  touchTimestamp() {
    const ts = nowTime();
    this.setSetting('last_updated', ts);
    return ts;
  },

  saveAgents(agents) {
    const stmt = db.prepare(`
      UPDATE agents
      SET room_id = ?, target_room_id = ?, status = ?, bubble = ?
      WHERE id = ?
    `);
    db.exec('BEGIN');
    try {
      for (const a of agents) {
        stmt.run(a.roomId, a.targetRoomId || null, a.status, a.bubble || null, a.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },

  insertTask(task) {
    const minOrder = db.prepare('SELECT COALESCE(MIN(sort_order), 0) AS m FROM tasks').get().m;
    db.prepare(`
      INSERT INTO tasks (
        id, title, tag, source_room_id, assigned_room_id, status, progress,
        summary, output, qa_note, ai_provider, created_at, updated_at, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      task.id,
      task.title,
      task.tag || null,
      task.sourceRoomId,
      task.assignedRoomId || 'cx',
      task.status,
      task.progress ?? 0,
      task.summary || null,
      task.output || null,
      task.qaNote || null,
      task.aiProvider || null,
      task.createdAt,
      task.createdAt,
      minOrder - 1
    );
  },

  updateTask(taskId, fields) {
    const ts = nowTime();
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!current) return null;

    db.prepare(`
      UPDATE tasks
      SET status = ?, progress = ?, summary = ?, output = ?, qa_note = ?, ai_provider = ?, updated_at = ?
      WHERE id = ?
    `).run(
      fields.status ?? current.status,
      fields.progress ?? current.progress,
      fields.summary !== undefined ? fields.summary : current.summary,
      fields.output !== undefined ? fields.output : current.output,
      fields.qaNote !== undefined ? fields.qaNote : current.qa_note,
      fields.aiProvider !== undefined ? fields.aiProvider : current.ai_provider,
      ts,
      taskId
    );
    return ts;
  },

  addTaskLog({ taskId, agentId, agentName, action, feedback, outputSnapshot }) {
    db.prepare(`
      INSERT INTO task_logs (task_id, agent_id, agent_name, action, feedback, output_snapshot, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      taskId,
      agentId || null,
      agentName || null,
      action,
      feedback || null,
      outputSnapshot || null,
      nowTime()
    );
  },

  getTaskLogs(taskId) {
    return db
      .prepare(
        `SELECT id, task_id AS taskId, agent_id AS agentId, agent_name AS agentName,
                action, feedback, output_snapshot AS outputSnapshot, created_at AS createdAt
         FROM task_logs WHERE task_id = ? ORDER BY id ASC`
      )
      .all(taskId);
  },

  insertAgent(agent) {
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM agents').get().m;
    db.prepare(`
      INSERT INTO agents (
        id, initials, name, role, room_id, home_room_id, target_room_id,
        color, status, bubble, seat_index, system_prompt, model, provider, api_key, base_url, is_custom, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      agent.id,
      agent.initials,
      agent.name,
      agent.role,
      agent.roomId,
      agent.homeRoomId,
      agent.targetRoomId || null,
      agent.color,
      agent.status || 'idle',
      agent.bubble || null,
      agent.seatIndex ?? 0,
      agent.systemPrompt || null,
      agent.model || null,
      agent.provider || 'system',
      agent.apiKey || null,
      agent.baseUrl || null,
      agent.isCustom ? 1 : 0,
      maxOrder + 1
    );
  },

  getAgentWithSecret(agentId) {
    const a = db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId);
    if (!a) return null;
    return {
      id: a.id,
      name: a.name,
      role: a.role,
      roomId: a.room_id,
      homeRoomId: a.home_room_id,
      systemPrompt: a.system_prompt || null,
      model: a.model || null,
      provider: a.provider || 'system',
      apiKey: a.api_key || null,
      baseUrl: a.base_url || null,
    };
  },

  deleteAgent(agentId) {
    db.prepare('DELETE FROM agents WHERE id = ? AND is_custom = 1').run(agentId);
  },
};
