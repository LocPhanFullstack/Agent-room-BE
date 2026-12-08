import { officeDb } from '../db/database.js';
import {
  generateWorkDeliverable,
  getAiConfig,
  reviewDeliverableQA,
} from './aiService.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class OfficeOrchestrator {
  constructor() {
    this.subscribers = new Set();
    this.state = officeDb.getFullState();
    this.tickCount = 0;
    this.startAmbientLoop();
  }

  refreshAndBroadcast({ saveAgents = false } = {}) {
    if (saveAgents) {
      officeDb.saveAgents(this.state.agents);
    }
    officeDb.touchTimestamp();
    this.state = officeDb.getFullState();
    this.broadcast();
  }

  getPublicState() {
    const ai = getAiConfig();
    const ceo = this.state.agents.find((a) => a.id === 'ta');
    return {
      ...this.state,
      ceoName: ceo?.name || 'Giám đốc điều hành',
      presets: [
        { title: 'Thiết kế luồng ZNS nhắc giỏ hàng BF26', sourceRoomId: 'zalo', tag: 'mẫu' },
        { title: 'Kiểm thử webhook đơn hàng giờ cao điểm', sourceRoomId: 'it', tag: 'hạ tầng' },
        { title: 'Lên kịch bản livestream Flash Sale 12.12', sourceRoomId: 'content', tag: 'chiến dịch' },
        { title: 'Dự toán ngân sách voucher VIP tháng 12', sourceRoomId: 'finance', tag: 'ngân sách' },
        { title: 'Phân tích cohort khách hàng quay lại', sourceRoomId: 'bi', tag: 'báo cáo' },
      ],
      aiMode: ai.provider,
      aiModel: ai.model,
      dbEngine: 'sqlite',
    };
  }

  subscribe(res) {
    this.subscribers.add(res);
    res.write(`data: ${JSON.stringify(this.getPublicState())}\n\n`);
    return () => {
      this.subscribers.delete(res);
    };
  }

  broadcast() {
    const payload = `data: ${JSON.stringify(this.getPublicState())}\n\n`;
    for (const res of this.subscribers) {
      try {
        res.write(payload);
      } catch {
        this.subscribers.delete(res);
      }
    }
  }

  toggleRunning() {
    const next = !this.state.isRunning;
    officeDb.setSetting('is_running', next ? '1' : '0');
    this.refreshAndBroadcast();
    return this.getPublicState();
  }

  resetSample() {
    this.tickCount = 0;
    this.state = officeDb.resetSample();
    this.broadcast();
    return this.getPublicState();
  }

  getTaskLogs(taskId) {
    return officeDb.getTaskLogs(taskId);
  }

  addAgent({ name, role, roomId, systemPrompt, model, provider, apiKey, baseUrl }) {
    const room = this.state.rooms.find((r) => r.id === roomId) || this.state.rooms[0];
    const cleanName = name.trim();
    const parts = cleanName.split(/\s+/).filter(Boolean);
    const initials =
      parts.length >= 2
        ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
        : cleanName.slice(0, 2).toUpperCase();

    const roomAgents = this.state.agents.filter((a) => a.homeRoomId === room.id);
    const newAgent = {
      id: `agent-${Date.now()}`,
      initials,
      name: cleanName,
      role: role?.trim() || `Subagent · ${room.name}`,
      roomId: room.id,
      homeRoomId: room.id,
      targetRoomId: null,
      color: room.color,
      status: 'idle',
      bubble: 'Sẵn sàng nhận việc!',
      seatIndex: roomAgents.length,
      systemPrompt: systemPrompt?.trim() || null,
      model: model?.trim() || null,
      provider: provider || 'system',
      apiKey: apiKey?.trim() || null,
      baseUrl: baseUrl?.trim() || null,
      isCustom: true,
    };

    officeDb.insertAgent(newAgent);
    this.refreshAndBroadcast();
    return newAgent;
  }

  removeAgent(agentId) {
    officeDb.deleteAgent(agentId);
    this.refreshAndBroadcast();
    return this.getPublicState();
  }

  approveTask(taskId) {
    officeDb.updateTask(taskId, { status: 'completed', progress: 100 });
    officeDb.addTaskLog({
      taskId,
      agentId: 'ta',
      agentName: 'Lộc đẹp trai',
      action: 'approved',
      feedback: 'Đã duyệt đầu ra cuối cùng.',
    });

    const latest = officeDb.getFullState();
    const stillPending = latest.tasks.some((t) => t.status === 'pending_approval');
    this.state.agents = latest.agents.map((a) =>
      a.id === 'ta'
        ? {
            ...a,
            status: stillPending ? 'waiting_approval' : 'idle',
            bubble: 'Đã duyệt đầu ra ✓',
          }
        : a
    );
    this.refreshAndBroadcast({ saveAgents: true });
    return this.getPublicState();
  }

  createAndRunTask({ title, sourceRoomId, tag, summary }) {
    const now = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    const newTask = {
      id: `task-${Date.now()}`,
      title: title.trim(),
      tag: tag?.trim() || null,
      sourceRoomId,
      assignedRoomId: 'cx',
      status: 'running',
      progress: 15,
      summary: summary?.trim() || 'Yêu cầu mới được giao từ Phòng CX điều hành.',
      output: null,
      qaNote: null,
      aiProvider: null,
      createdAt: now,
    };

    officeDb.insertTask(newTask);
    officeDb.addTaskLog({
      taskId: newTask.id,
      agentId: 'disp',
      agentName: 'Dispatcher',
      action: 'dispatched',
      feedback: `Giao việc cho phòng ${sourceRoomId.toUpperCase()}`,
    });

    this.refreshAndBroadcast();
    this.runPipeline(newTask.id, null);
    return newTask;
  }

  returnAndRerunTask(taskId, feedback) {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return null;

    const fbText = feedback?.trim() || 'Cần chi tiết và rõ ràng hơn';
    officeDb.updateTask(taskId, {
      status: 'running',
      progress: 20,
      summary: `Trả lại chỉnh sửa: "${fbText}"`,
    });
    officeDb.addTaskLog({
      taskId,
      agentId: 'ta',
      agentName: 'Lộc đẹp trai',
      action: 'returned',
      feedback: fbText,
    });

    const latest = officeDb.getFullState();
    const stillPending = latest.tasks.some((t) => t.status === 'pending_approval');
    this.state.agents = latest.agents.map((a) =>
      a.id === 'ta'
        ? {
            ...a,
            status: stillPending ? 'waiting_approval' : 'idle',
            bubble: 'Trả lại chỉnh sửa',
          }
        : a
    );

    this.refreshAndBroadcast({ saveAgents: true });
    this.runPipeline(taskId, fbText);
    return this.getPublicState();
  }

  async runPipeline(taskId, feedback) {
    const getTask = () => officeDb.getFullState().tasks.find((t) => t.id === taskId);
    const task = getTask();
    if (!task) return;

    const room =
      this.state.rooms.find((r) => r.id === task.sourceRoomId) || this.state.rooms[0];
    const roomPool = this.state.agents.filter((a) => a.homeRoomId === room.id);
    const worker =
      roomPool.find((a) => a.status === 'idle') ||
      roomPool[0] ||
      this.state.agents[0];

    const qaPool = this.state.agents.filter((a) => a.homeRoomId === 'qa');
    const qaAgent = qaPool.find((a) => a.status === 'idle') || qaPool[0] || { id: 'qa1', name: 'Bảo Trâm' };

    // Phase 1: Dispatcher walks to target room
    this.state.agents = this.state.agents.map((a) =>
      a.id === 'disp'
        ? {
            ...a,
            status: 'moving',
            roomId: room.id,
            targetRoomId: room.id,
            bubble: `Giao việc → ${room.shortCode}`,
          }
        : a
    );
    this.refreshAndBroadcast({ saveAgents: true });
    await sleep(1400);

    // Phase 2: Worker starts working & Dispatcher returns to CX
    this.state.agents = this.state.agents.map((a) => {
      if (a.id === 'disp') {
        return { ...a, status: 'idle', roomId: 'cx', targetRoomId: null, bubble: null };
      }
      if (a.id === worker.id) {
        return {
          ...a,
          roomId: room.id,
          status: 'working',
          bubble: feedback ? 'Đang sửa theo góp ý...' : 'AI đang xử lý...',
        };
      }
      return a;
    });
    officeDb.updateTask(taskId, { progress: 55 });
    this.refreshAndBroadcast({ saveAgents: true });

    const workerWithSecret = officeDb.getAgentWithSecret(worker.id) || worker;
    const deliverable = await generateWorkDeliverable({
      task: getTask() || task,
      room,
      agent: workerWithSecret,
      feedback,
    });
    officeDb.addTaskLog({
      taskId,
      agentId: worker.id,
      agentName: worker.name,
      action: 'generated',
      feedback: deliverable.summary,
      outputSnapshot: deliverable.output,
    });
    await sleep(1000);

    // Phase 3: Move to Team QA-QC
    officeDb.updateTask(taskId, {
      status: 'qa_review',
      progress: 75,
      summary: deliverable.summary,
      output: deliverable.output,
      aiProvider: deliverable.aiProvider,
    });
    this.state.agents = this.state.agents.map((a) => {
      if (a.id === worker.id) {
        return { ...a, status: 'idle', bubble: 'Đã chuyển QA ✓' };
      }
      if (a.id === qaAgent.id) {
        return { ...a, status: 'working', bubble: 'Đang soát đầu ra QA' };
      }
      return a;
    });
    this.refreshAndBroadcast({ saveAgents: true });

    const qaResult = await reviewDeliverableQA({
      task: getTask() || task,
      output: deliverable.output,
    });
    officeDb.addTaskLog({
      taskId,
      agentId: qaAgent.id,
      agentName: `${qaAgent.name} (QA-QC)`,
      action: 'qa_checked',
      feedback: qaResult.qaNote,
    });
    await sleep(1400);

    // Phase 4: Deliver to Phòng CX for approval
    officeDb.updateTask(taskId, {
      status: 'pending_approval',
      progress: 100,
      qaNote: qaResult.qaNote,
    });
    this.state.agents = this.state.agents.map((a) => {
      if (a.id === qaAgent.id) {
        return { ...a, status: 'idle', bubble: null };
      }
      if (a.id === worker.id) {
        return { ...a, bubble: null };
      }
      if (a.id === 'ta') {
        return { ...a, status: 'waiting_approval', bubble: 'Có đầu ra mới chờ duyệt!' };
      }
      return a;
    });
    this.refreshAndBroadcast({ saveAgents: true });
  }

  startAmbientLoop() {
    setInterval(() => {
      if (!this.state.isRunning) return;
      this.tickCount += 1;
      let changed = false;

      this.state.agents = this.state.agents.map((a) => {
        if (a.id === 'ta' && a.bubble && this.tickCount % 3 === 0) {
          changed = true;
          return { ...a, bubble: null };
        }
        if (a.status === 'moving' && (a.targetRoomId === 'pantry' || a.targetRoomId === 'gaming')) {
          if (this.tickCount % 3 === 0) {
            changed = true;
            return {
              ...a,
              roomId: a.homeRoomId,
              targetRoomId: null,
              status: 'idle',
              bubble: null,
            };
          }
        }
        return a;
      });

      if (this.tickCount % 4 === 0) {
        const movingCount = this.state.agents.filter((a) => a.status === 'moving').length;
        if (movingCount < 2) {
          const idlePool = this.state.agents.filter(
            (a) => a.status === 'idle' && a.id !== 'ta' && a.id !== 'disp' && a.homeRoomId !== 'qa'
          );
          if (idlePool.length > 0) {
            const pick = idlePool[this.tickCount % idlePool.length];
            const goPantry = this.tickCount % 8 === 0;
            const targetRoomId = goPantry ? 'pantry' : 'gaming';
            const bubble = goPantry ? 'Đi pha cà phê' : 'Giải lao chút nhé';
            this.state.agents = this.state.agents.map((a) =>
              a.id === pick.id
                ? { ...a, status: 'moving', roomId: targetRoomId, targetRoomId, bubble }
                : a
            );
            changed = true;
          }
        }
      }

      if (changed) {
        this.refreshAndBroadcast({ saveAgents: true });
      }
    }, 4000);
  }
}

export const orchestrator = new OfficeOrchestrator();
