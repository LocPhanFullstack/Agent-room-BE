# Routine Office BE (Backend)

Backend điều phối Multi-Agent AI, lưu trữ SQLite và đẩy trạng thái realtime qua Server-Sent Events (SSE) cho **Routine - CX Office**.

## Tính năng chính

- **Luồng xử lý Multi-Agent tự động:**
  1. `Dispatcher` (`Phòng CX`) nhận yêu cầu mới và di chuyển tới phòng phụ trách.
  2. Hệ thống tự chọn Agent đang `idle` trong phòng đó để thực thi và gọi AI tạo đầu ra (`summary`, `output`).
  3. Chuyển sang `Team QA-QC` kiểm tra chéo (`qaNote`).
  4. Gửi về `Phòng CX` chờ Giám đốc điều hành **Duyệt** hoặc **Trả lại** (kèm góp ý để AI sửa lại).
- **Hỗ trợ đa AI Provider cho từng Agent:**
  - `system`: Dùng `GEMINI_API_KEY` mặc định trong `.env` (nếu bỏ trống sẽ chạy chế độ `Demo AI`).
  - `gemini`: Gemini API Key riêng của user.
  - `openai`: OpenAI ChatGPT (`gpt-4o-mini`, `gpt-4o`, ...).
  - `anthropic`: Claude (`claude-3-5-haiku-latest`, ...).
  - `openai_compatible`: Ollama local (`http://127.0.0.1:11434/v1`), Groq, OpenRouter, DeepSeek...
- **Lưu trữ SQLite (`node:sqlite` tích hợp sẵn):**
  - Tự động tạo `data/routine.db` với 5 bảng: `rooms`, `agents`, `tasks`, `task_logs`, `office_settings`.
  - Ghi lại toàn bộ lịch sử `dispatched`, `generated`, `qa_checked`, `returned`, `approved` trong `task_logs`.

## Yêu cầu hệ thống

- **Node.js >= 22.5.0** (bắt buộc để dùng module `node:sqlite` tích hợp sẵn).

## Cài đặt & Chạy Local

```bash
npm install
```

Tạo file `.env` từ `.env.example`:

```env
PORT=4000
GEMINI_API_KEY=AIza...cua_ban
GEMINI_MODEL=gemini-3.5-flash-lite
```

Khởi chạy server:

```bash
npm run start
# hoặc chạy watch mode khi dev:
npm run dev
```

Server mặc định chạy tại: `http://127.0.0.1:4000` (bind `0.0.0.0`).

## Danh sách API chính

| Method | Endpoint | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Kiểm tra trạng thái server, AI mode & SQLite |
| `GET` | `/api/state` | Lấy toàn bộ `rooms`, `agents`, `tasks`, `presets`, `ceoName` |
| `GET` | `/api/events` | Stream SSE đẩy state realtime về Frontend |
| `POST` | `/api/tasks` | Tạo task mới & kích hoạt luồng Multi-Agent |
| `GET` | `/api/tasks/:id/logs` | Lấy lịch sử xử lý (`task_logs`) của 1 task |
| `POST` | `/api/tasks/:id/approve` | Duyệt hoàn thành task |
| `POST` | `/api/tasks/:id/return` | Trả lại task kèm `feedback` để AI sửa lại |
| `POST` | `/api/agents` | Thêm Agent mới (kèm provider, model, API key riêng) |
| `POST` | `/api/agents/test` | Kiểm tra kết nối AI trước khi lưu Agent |
| `DELETE` | `/api/agents/:id` | Xóa Agent tùy chỉnh (`is_custom = 1`) |
| `POST` | `/api/simulation/toggle` | Bật/tắt mô phỏng hoạt động nền |
| `POST` | `/api/simulation/reset` | Reset dữ liệu SQLite về trạng thái ban đầu |

## Deploy lên Cloud (Render / Railway)

- **Build Command:** `npm install`
- **Start Command:** `npm start`
- **Environment Variables:** `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`
- Đã khai báo `"engines": { "node": ">=22.5.0" }` trong `package.json` và bind `0.0.0.0` trong `src/server.js`.
- *(Lưu ý: Để giữ file `data/routine.db` không bị mất khi server ngủ/redeploy, hãy gắn Persistent Disk / Volume vào thư mục `data/`.)*
