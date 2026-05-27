# DeepSeek Bridge — 连接 Codex 与 DeepSeek

在本机运行一个轻量代理服务，将 OpenAI **Responses API** 请求翻译为 DeepSeek **Chat Completions** 格式，使 [Codex](https://github.com/openai/codex) 桌面版可以直接使用 DeepSeek 模型。

## 快速开始

```bash
# 1. 编辑 .env 填入你的 DeepSeek API Key
cp .env .env.bak
# 编辑 .env，将 DEEPSEEK_API_KEY 设为你的真实密钥

# 2. 安装依赖
npm install

# 3. 启动服务
npm start
```

服务启动后会在 `http://localhost:3000` 监听。

## 在 Codex 中配置

将 Codex 的 API Base URL 设置为：

```
http://localhost:3000/v1
```

不需要修改其他设置 — 桥接层会自动处理格式转换。

### 模型映射

Codex 发送的 `model` 字段（如 `gpt-4o`）会被记录，但实际调用的 DeepSeek 模型由环境变量 `BRIDGE_MODEL` 控制：

| 变量值 | 对应模型 |
|--------|---------|
| `deepseek-v4-pro`（默认） | DeepSeek-V4-Pro |
| `deepseek-reasoner` | DeepSeek-R1 |

## 支持的功能

- **Text generation** — 基础文本对话，流式（SSE）和非流式
- **System instructions** — Codex 的 `instructions` 字段映射为 system message
- **Multi-turn** — Codex 的 `previous_response_id` 不会自动保留历史；建议在 Codex 对话设置中启用本地历史管理
- **Token usage** — 透传 DeepSeek 返回的用量数据
- **Error translation** — DeepSeek 错误响应转译为 Responses API 格式

## 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `DEEPSEEK_API_KEY` | — | **必填** DeepSeek API Key |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek API 地址（可改为兼容 API） |
| `PORT` | `3000` | 桥接服务监听端口 |
| `BRIDGE_MODEL` | `deepseek-chat` | 实际调用的模型名 |

## API 端点

| 路径 | 方法 | 说明 |
|------|------|------|
| `/v1/responses` | POST | 代理 Responses API → DeepSeek |
| `/v1/models` | GET | 列出可用模型（透传 DeepSeek 列表） |
| `/v1/health` | GET | 健康检查 |

## 原理

```
Codex (Responses API)        Bridge (localhost:3000)        DeepSeek API
     │                               │                          │
     │  POST /v1/responses           │                          │
     │  {                            │                          │
     │    model: "gpt-4o",           │                          │
     │    input: "Hello",            │                          │
     │    instructions: "..."        │                          │
     │  }                            │                          │
     │ ─────────────────────────►    │                          │
     │                               │  POST /v1/chat/completions
     │                               │  {                        │
     │                               │    model: "deepseek-chat" │
     │                               │    messages: [...]        │
     │                               │  }                        │
     │                               │ ───────────────────────►  │
     │                               │                          │
     │                               │  ◄─────────────────────── │
     │                               │  { choices: [...], usage }│
     │  ◄─────────────────────────    │                          │
     │  {                            │                          │
     │    object: "response",        │                          │
     │    output: [{...}],           │                          │
     │    usage: {...}               │                          │
     │  }                            │                          │
```

## License

MIT
