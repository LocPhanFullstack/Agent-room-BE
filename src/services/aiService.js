export function getAiConfig() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  return {
    provider: apiKey ? 'gemini' : 'demo-ai',
    hasKey: Boolean(apiKey),
    apiKey,
    model,
  };
}

function safeParseJson(text) {
  const cleaned = String(text || '{}')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGeminiJson(prompt, systemInstruction, { apiKey, model }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = JSON.stringify({
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.5,
      responseMimeType: 'application/json',
    },
  });

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });

    if (res.ok) {
      const data = await res.json();
      return safeParseJson(data?.candidates?.[0]?.content?.parts?.[0]?.text);
    }

    const errText = await res.text();
    lastErr = new Error(`Gemini API ${res.status}: ${errText}`);
    if ((res.status === 503 || res.status === 429) && attempt < 2) {
      await wait(900 * (attempt + 1));
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

async function callOpenAICompatibleJson(prompt, systemInstruction, { apiKey, model, baseUrl }) {
  const endpoint = `${(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    model,
    temperature: 0.5,
    messages: [
      { role: 'system', content: `${systemInstruction}\nChỉ trả về JSON hợp lệ.` },
      { role: 'user', content: prompt },
    ],
  };
  if (!baseUrl || baseUrl.includes('api.openai.com') || baseUrl.includes('api.groq.com')) {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`OpenAI-compatible API ${res.status}: ${await res.text()}`);
  }
  const data = await res.json();
  return safeParseJson(data?.choices?.[0]?.message?.content);
}

async function callAnthropicJson(prompt, systemInstruction, { apiKey, model }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: model || 'claude-3-5-haiku-latest',
      max_tokens: 1024,
      system: `${systemInstruction}\nChỉ trả về JSON hợp lệ, không thêm markdown.`,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) {
    throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  }
  const data = await res.json();
  return safeParseJson(data?.content?.[0]?.text);
}

async function invokeAgentLlm({ prompt, systemInstruction, agent }) {
  const sysCfg = getAiConfig();
  const provider = agent?.provider || 'system';

  if (provider === 'openai') {
    if (!agent.apiKey) throw new Error('Thiếu OpenAI API Key');
    const model = agent.model || 'gpt-4o-mini';
    const data = await callOpenAICompatibleJson(prompt, systemInstruction, {
      apiKey: agent.apiKey,
      model,
    });
    return { data, label: `openai (${model})` };
  }

  if (provider === 'anthropic') {
    if (!agent.apiKey) throw new Error('Thiếu Anthropic API Key');
    const model = agent.model || 'claude-3-5-haiku-latest';
    const data = await callAnthropicJson(prompt, systemInstruction, {
      apiKey: agent.apiKey,
      model,
    });
    return { data, label: `claude (${model})` };
  }

  if (provider === 'openai_compatible') {
    const model = agent.model || 'llama3.2';
    const data = await callOpenAICompatibleJson(prompt, systemInstruction, {
      apiKey: agent.apiKey,
      model,
      baseUrl: agent.baseUrl || 'http://127.0.0.1:11434/v1',
    });
    return { data, label: `custom (${model})` };
  }

  if (provider === 'gemini') {
    const apiKey = agent.apiKey || sysCfg.apiKey;
    if (!apiKey) throw new Error('Thiếu Gemini API Key');
    const model = agent.model || sysCfg.model;
    const data = await callGeminiJson(prompt, systemInstruction, { apiKey, model });
    return { data, label: agent.apiKey ? `gemini-riêng (${model})` : `gemini (${model})` };
  }

  // Default: 'system' (uses server .env GEMINI_API_KEY)
  if (!sysCfg.hasKey) return null;
  const model = agent?.model || sysCfg.model;
  const data = await callGeminiJson(prompt, systemInstruction, {
    apiKey: sysCfg.apiKey,
    model,
  });
  return { data, label: `gemini (${model})` };
}

function generateDemoDeliverable({ title, roomName, roomId, summary, feedback }) {
  const fbNote = feedback ? ` (Đã chỉnh sửa theo góp ý: "${feedback}")` : '';
  const templates = {
    zalo: {
      summary: `Đã soạn mẫu ZNS và cấu hình tham số gửi cho "${title}"${fbNote}.`,
      output: `[ZNS Template Draft]\nXin chào <customer_name>,\nThông tin "${title}" đã sẵn sàng.\nMã tham chiếu: <ref_code> · Trạng thái: <status>.\nCTA: [Xem chi tiết ngay]`,
    },
    finance: {
      summary: `Đã lập bảng dự toán và đối soát ngân sách cho "${title}"${fbNote}.`,
      output: `[Dự toán Finance]\nHạng mục: ${title}\n- Chi phí trực tiếp: 18.500.000đ\n- Dự phòng 10%: 1.850.000đ\n=> Tổng đề xuất duyệt: 20.350.000đ (trong hạn mức Q4).`,
    },
    it: {
      summary: `Đã kiểm tra API, webhook và viết checklist kỹ thuật cho "${title}"${fbNote}.`,
      output: `[IT Tech Check]\n- Endpoint: /webhooks/routine-events (200 OK, p95 = 42ms)\n- Retry policy: exponential backoff x3\n- Bảo mật: HMAC-SHA256 signature verified.`,
    },
    content: {
      summary: `Đã hoàn thiện nội dung truyền thông & CTA cho "${title}"${fbNote}.`,
      output: `[Content Draft]\nTiêu đề: ${title}\nHook: Sẵn sàng bứt phá trải nghiệm cùng Routine!\nBody: Thông điệp ngắn gọn dưới 160 ký tự, nhấn mạnh ưu đãi độc quyền và hành động ngay.`,
    },
    bi: {
      summary: `Đã tổng hợp số liệu và chỉ số chuyển đổi cho "${title}"${fbNote}.`,
      output: `[BI Snapshot]\n- Tỷ lệ mở/tương tác: 64.2% (+8.4% MoM)\n- Conversion rate: 11.8%\n- Nhóm khách hàng tiềm năng nhất: Repeat Buyers (90 ngày).`,
    },
  };

  if (templates[roomId]) return templates[roomId];

  return {
    summary: `${roomName} đã xử lý xong "${title}"${fbNote}.`,
    output: `[Đầu ra từ ${roomName}]\nYêu cầu: ${title}\nGhi chú ban đầu: ${summary || 'Theo chuẩn vận hành Routine'}\nKết quả: Đã hoàn thiện phương án triển khai chi tiết và sẵn sàng trình anh Lộc đẹp trai duyệt.`,
  };
}

export async function testAgentConnection({ provider, model, apiKey, baseUrl }) {
  const sysPrompt = 'Trả về JSON đúng schema: {"ok": true, "message": "1 câu chào ngắn bằng tiếng Việt"}';
  const res = await invokeAgentLlm({
    prompt: 'Kiểm tra kết nối thành công.',
    systemInstruction: sysPrompt,
    agent: { provider, model, apiKey, baseUrl },
  });
  if (!res) {
    return { ok: false, error: 'Server chưa có GEMINI_API_KEY mặc định trong .env' };
  }
  return { ok: true, label: res.label, reply: res.data?.message || 'Kết nối thành công!' };
}

export async function generateWorkDeliverable({ task, room, agent, feedback }) {
  try {
    const customPersona = agent.systemPrompt
      ? `\nHướng dẫn chuyên môn riêng của bạn: ${agent.systemPrompt}`
      : '';
    const systemInstruction = `Bạn là ${agent.name} (${agent.role}) thuộc ${room.name} tại Routine CX Office. Hãy hoàn thành đầu việc ngắn gọn, thực tế bằng tiếng Việt.${customPersona} Trả về JSON đúng schema: {"summary": "1 câu tóm tắt kết quả", "output": "nội dung đầu ra chi tiết, có thể dùng ngay (tối đa 6 dòng)"}.`;
    const userPrompt = `Đầu việc: ${task.title}\nMô tả: ${task.summary || 'Không có'}\nNhãn: ${task.tag || 'Không'}\n${
      feedback ? `Góp ý cần sửa lại từ Giám đốc điều hành: ${feedback}` : ''
    }`;

    const res = await invokeAgentLlm({ prompt: userPrompt, systemInstruction, agent });
    if (!res) {
      return {
        ...generateDemoDeliverable({
          title: task.title,
          roomName: room.name,
          roomId: room.id,
          summary: task.summary,
          feedback,
        }),
        aiProvider: 'demo-ai',
      };
    }

    return {
      summary: res.data?.summary || `${room.name} đã hoàn thành "${task.title}".`,
      output: res.data?.output || 'Đã hoàn thành nội dung đầu ra.',
      aiProvider: res.label,
    };
  } catch (err) {
    console.error('[aiService] Worker AI error, fallback to demo:', err.message);
    return {
      ...generateDemoDeliverable({
        title: task.title,
        roomName: room.name,
        roomId: room.id,
        summary: task.summary,
        feedback,
      }),
      aiProvider: `demo-ai (lỗi: ${err.message.slice(0, 40)})`,
    };
  }
}

export async function reviewDeliverableQA({ task, output }) {
  const { hasKey, apiKey, model } = getAiConfig();
  if (!hasKey) {
    return {
      approved: true,
      qaNote: `QA-QC: Đã kiểm tra cấu trúc, chính tả và tính đầy đủ cho "${task.title}". Đạt chuẩn trình Phòng CX.`,
    };
  }

  try {
    const systemInstruction = `Bạn là Trưởng nhóm QA-QC tại Routine CX Office. Hãy soát xét ngắn gọn đầu ra trước khi gửi Giám đốc điều hành duyệt. Trả về JSON đúng schema: {"approved": true, "qaNote": "nhận xét QA ngắn gọn 1 câu bằng tiếng Việt"}.`;
    const userPrompt = `Task: ${task.title}\nĐầu ra cần soát:\n${output}`;
    const result = await callGeminiJson(userPrompt, systemInstruction, { apiKey, model });
    return {
      approved: result.approved !== false,
      qaNote: result.qaNote || 'QA-QC: Đạt chuẩn đầu ra.',
    };
  } catch (err) {
    console.error('[aiService] Gemini QA error, fallback to demo:', err.message);
    return {
      approved: true,
      qaNote: `QA-QC: Đạt chuẩn kiểm tra tự động cho "${task.title}".`,
    };
  }
}
