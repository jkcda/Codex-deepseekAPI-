const config = require('./config');

const DEEPSEEK_CHAT_URL = `${config.deepseek.baseUrl}/v1/chat/completions`;
const DEEPSEEK_MODELS_URL = `${config.deepseek.baseUrl}/v1/models`;

// ── Responses API → DeepSeek Chat Completions ──────────────────────────

function buildDeepSeekMessages(responsesInput, instructions) {
  const messages = [];

  // Instructions map to a system message
  if (instructions) {
    messages.push({ role: 'system', content: instructions });
  }

  // input can be a plain string or an array of input_items
  if (typeof responsesInput === 'string') {
    messages.push({ role: 'user', content: responsesInput });
  } else if (Array.isArray(responsesInput)) {
    for (const item of responsesInput) {
      if (item.type === 'message' || item.role) {
        // { role: 'user', content: [...] }  or  { type: 'message', role: 'user', content: [...] }
        // Normalize Responses API roles to Chat Completions roles
        const ROLE_MAP = { developer: 'system', system: 'system' };
        const role = ROLE_MAP[item.role] || item.role || 'user';
        let content = '';
        if (typeof item.content === 'string') {
          content = item.content;
        } else if (Array.isArray(item.content)) {
          // content array — extract text from input_text / output_text parts
          content = item.content
            .map((part) => {
              if (part.type === 'input_text' || part.type === 'output_text') {
                return part.text || '';
              }
              // future: handle image_file, file, etc.
              return '';
            })
            .join('');
        }
        if (content) messages.push({ role, content });
      }
    }
  }

  // Ensure at least one user message
  if (messages.length === 0 || messages.every((m) => m.role !== 'user')) {
    messages.push({ role: 'user', content: '' });
  }

  return messages;
}

function buildDeepSeekRequest(responsesReq) {
  const messages = buildDeepSeekMessages(
    responsesReq.input,
    responsesReq.instructions
  );

  const body = {
    model: config.bridgeModel,
    messages,
    stream: responsesReq.stream === true,
    max_tokens: responsesReq.max_output_tokens ?? undefined,
    temperature: responsesReq.temperature ?? undefined,
    stop: responsesReq.stop ?? undefined,
  };

  // Strip undefined keys
  for (const k of Object.keys(body)) {
    if (body[k] === undefined) delete body[k];
  }

  return body;
}

// ── DeepSeek Chat Completions → Responses API ──────────────────────────

let _counter = 0;
function uid(prefix) {
  return `${prefix}_${Date.now()}_${++_counter}`;
}

function toResponsesResponse(chatResp, requestModel) {
  const choice = chatResp.choices?.[0];
  const message = choice?.message ?? { role: 'assistant', content: '' };
  const text = message.content || '';

  return {
    id: uid('resp'),
    object: 'response',
    status: 'completed',
    model: requestModel || chatResp.model || config.bridgeModel,
    created: Math.floor(Date.now() / 1000),
    output: [
      {
        type: 'message',
        id: uid('msg'),
        role: message.role || 'assistant',
        content: [
          {
            type: 'output_text',
            text,
            annotations: [],
          },
        ],
      },
    ],
    usage: chatResp.usage
      ? {
          input_tokens: chatResp.usage.prompt_tokens ?? 0,
          output_tokens: chatResp.usage.completion_tokens ?? 0,
          total_tokens: chatResp.usage.total_tokens ?? 0,
        }
      : undefined,
  };
}

function toResponsesError(status, chatErrBody) {
  return {
    id: `error_${Date.now()}`,
    object: 'response',
    status: 'failed',
    error: {
      code: status,
      message:
        chatErrBody?.error?.message ||
        chatErrBody?.error ||
        'Unknown upstream error',
    },
  };
}

// ── Streaming: Translate SSE chunks on the fly ─────────────────────────

/**
 * Returns an async generator that reads DeepSeek SSE lines and yields
 * Responses-format SSE event strings.
 */
async function* streamTranslator(rawStream, requestModel) {
  const respId = uid('resp');
  const msgId = uid('msg');
  const model = requestModel || config.bridgeModel;
  const created = Math.floor(Date.now() / 1000);
  let fullText = '';
  let started = false;

  for await (const line of rawStream) {
    if (!line.startsWith('data: ')) continue;
    const chunkData = line.slice(6).trim();
    if (chunkData === '[DONE]') break;

    let chunk;
    try {
      chunk = JSON.parse(chunkData);
    } catch {
      continue;
    }

    const delta = chunk.choices?.[0]?.delta;
    const finish = chunk.choices?.[0]?.finish_reason;
    const usage = chunk.usage;

    // ── Emit preamble events once ──
    if (!started) {
      started = true;
      yield sse('response.created', {
        type: 'response.created',
        response: {
          id: respId,
          object: 'response',
          status: 'in_progress',
          model,
          created,
          output: [],
          usage: null,
        },
      });
      yield sse('response.output_item.added', {
        type: 'response.output_item.added',
        item: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '', annotations: [] }],
          status: 'in_progress',
        },
      });
      yield sse('response.content_part.added', {
        type: 'response.content_part.added',
        part: { type: 'output_text', text: '', annotations: [] },
      });
    }

    // ── Text delta ──
    if (delta?.content) {
      fullText += delta.content;
      yield sse('response.output_text.delta', {
        type: 'response.output_text.delta',
        delta: delta.content,
        item_id: msgId,
      });
    }

    // ── Stream complete ──
    if (finish) {
      yield sse('response.output_text.done', {
        type: 'response.output_text.done',
        text: fullText,
        item_id: msgId,
      });
      yield sse('response.content_part.done', {
        type: 'response.content_part.done',
        part: { type: 'output_text', text: fullText, annotations: [] },
      });
      yield sse('response.output_item.done', {
        type: 'response.output_item.done',
        item: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: fullText, annotations: [] }],
          status: 'completed',
        },
      });
      yield sse('response.completed', {
        type: 'response.completed',
        response: {
          id: respId,
          object: 'response',
          status: 'completed',
          model,
          created,
          output: [
            {
              type: 'message',
              id: msgId,
              role: 'assistant',
              content: [
                { type: 'output_text', text: fullText, annotations: [] },
              ],
            },
          ],
          usage: usage
            ? {
                input_tokens: usage.prompt_tokens ?? 0,
                output_tokens: usage.completion_tokens ?? 0,
                total_tokens: usage.total_tokens ?? 0,
              }
            : null,
        },
      });
    }
  }
}

function sse(eventName, data) {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

// ── Models proxy ──────────────────────────────────────────────────────

function toResponsesModels(deepseekModels) {
  return {
    object: 'list',
    data: (deepseekModels.data || []).map((m) => ({
      id: m.id,
      object: 'model',
      created: m.created,
      owned_by: 'deepseek',
    })),
  };
}

module.exports = {
  buildDeepSeekRequest,
  toResponsesResponse,
  toResponsesError,
  streamTranslator,
  toResponsesModels,
  DEEPSEEK_CHAT_URL,
  DEEPSEEK_MODELS_URL,
};
