import { storage } from '@/utils/storage';

export interface LlmConfig {
  baseUrl: string; // 如 https://api.deepseek.com
  apiKey: string;
  model: string;
  provider: string;
  thinking?: boolean; // 是否开启思考模式（默认对 DeepSeek 开启）
}

export const LLM_PROVIDERS = [
  { key: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { key: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode', model: 'qwen-plus' },
  { key: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini' },
  { key: 'custom', label: '自定义（OpenAI 兼容）', baseUrl: '', model: '' },
];

export function getLlmConfig(): LlmConfig | null {
  const cfg = storage.get<LlmConfig | null>('llm', null);
  return cfg && cfg.apiKey ? cfg : null;
}

/** 探测连通性：GET /v1/models */
export async function probeLlm(baseUrl: string, apiKey: string): Promise<{ ok: boolean; hint?: string }> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.ok) return { ok: true };
    if (res.status === 401) return { ok: false, hint: 'Key 无效（401），请检查后重试' };
    return { ok: false, hint: `服务返回 ${res.status}，请确认 Base URL 是否正确` };
  } catch (e) {
    console.error('[probeLlm]', e);
    return { ok: false, hint: '网络连接失败，请检查 Base URL 或网络' };
  }
}

/** 多模态内容块：纯文本或图片（data URI）。OpenAI 兼容协议通用格式 */
export type LlmContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmContentPart[];
}

/** 按服务商注入思考模式参数；不思考时退回 temperature */
function applyThinkingParams(body: Record<string, unknown>, provider: string, thinking: boolean) {
  if (!thinking) {
    body.temperature = 0.7;
    return;
  }
  switch (provider) {
    case 'qwen': // 通义千问（DashScope 百炼）：enable_thinking 开关
      body.enable_thinking = true;
      break;
    case 'openai': // OpenAI o 系列推理模型
      body.reasoning_effort = 'high';
      break;
    case 'deepseek':
    default: // DeepSeek 及自定义 OpenAI 兼容端点
      body.thinking = { type: 'enabled' };
      body.reasoning_effort = 'high';
      break;
  }
}

/** 统一 chat 调用（OpenAI 兼容协议），失败返回 null。thinking 用于控制深度思考（所有服务商默认开启） */
export interface LlmResult {
  text: string | null;
  thinking: string | null;
}

/**
 * 完整版 chat：同时带回正文与思考链。
 * 超时 90 秒——主动消息走深度思考时常超过 20 秒，旧超时会把思考中的请求
 * 直接掐断并静默丢弃，导致主动消息永远排不上（已修复）。
 *
 * maxTokens 默认 8192：DeepSeek 思考模式下思维链和正文**共享**这个预算，
 * 2048 会被思考吃光导致正文截断甚至为空（主动消息、回访全部静默失败）。
 * 8192 = 旧版 deepseek-chat 的官方上限，V4 系列（384K 上限）也兼容。
 */
export async function llmChatFull(messages: LlmMessage[], maxTokens = 8192, thinking = true): Promise<LlmResult | null> {
  const cfg = getLlmConfig();
  if (!cfg) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    const body: Record<string, unknown> = {
      model: cfg.model,
      messages,
      max_tokens: maxTokens,
    };
    // 思考模式（默认开启）：按服务商注入参数；思考模式下不传 temperature
    if (cfg.thinking !== false) {
      applyThinkingParams(body, cfg.provider, thinking);
    } else {
      body.temperature = 0.7;
    }
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    clearTimeout(timeout);
    if (!res.ok) {
      console.error('[llmChat] HTTP', res.status);
      return null;
    }
    const data = await res.json();
    const msg = data?.choices?.[0]?.message;
    const text = msg?.content;
    const reasoning = msg?.reasoning_content;
    return {
      text: typeof text === 'string' && text.trim() ? text.trim() : null,
      thinking: typeof reasoning === 'string' && reasoning.trim() ? reasoning.trim() : null,
    };
  } catch (e) {
    console.error('[llmChat]', e);
    return null;
  }
}

/** 只取正文的便捷封装 */
export async function llmChat(messages: LlmMessage[], maxTokens = 8192, thinking = true): Promise<string | null> {
  const r = await llmChatFull(messages, maxTokens, thinking);
  return r?.text ?? null;
}

/** 流式调用控制柄：调用方置 aborted=true 再调 cancel()（由 client 注入，绑定 xhr.abort） */
export interface StreamCtl {
  aborted?: boolean;
  cancel?: () => void;
}

export interface LlmStreamResult {
  text: string | null;
  thinking: string | null;
  /** true = 服务端正常走完；false = 网络错误/超时/手动停止而中断（text 为 null 或半句残留） */
  done: boolean;
}

export interface LlmStreamOptions {
  maxTokens?: number;
  thinking?: boolean;
  ctl?: StreamCtl;
}

/**
 * 流式 chat（SSE），逐段回调 onDelta 输出正文增量，最终返回完整文本。
 * done=false 表示被中断（网络错误/超时/用户停止）——text 可能是半句残留；
 * 用户手动停止（ctl.aborted）时一律返回 null 文本，半句不算结果。
 * RN 的 fetch polyfill 不支持 response.body 流式读取，这里用 XMLHttpRequest 增量解析。
 * 思考模式下 DeepSeek 会先流式输出 reasoning_content（经 onThinking 回调），随后才是 content 正文。
 */
export function llmChatStream(
  messages: LlmMessage[],
  onDelta: (delta: string) => void,
  onThinking?: (thinking: string) => void,
  opts: LlmStreamOptions = {}
): Promise<LlmStreamResult> {
  const { maxTokens = 8192, thinking = true, ctl } = opts;
  const cfg = getLlmConfig();
  if (!cfg) return Promise.resolve({ text: null, thinking: null, done: false });

  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    // 中止句柄交给调用方（UI 停止按钮）
    if (ctl) {
      ctl.cancel = () => {
        try { xhr.abort(); } catch (e) { console.warn('[llmChatStream] cancel err', e); }
      };
    }
    const url = `${cfg.baseUrl.replace(/\/$/, '')}/v1/chat/completions`;
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Authorization', `Bearer ${cfg.apiKey}`);
    xhr.setRequestHeader('Accept', 'text/event-stream');

    const body: Record<string, unknown> = {
      model: cfg.model,
      messages,
      max_tokens: maxTokens,
      stream: true,
    };
    if (cfg.thinking !== false) {
      applyThinkingParams(body, cfg.provider, thinking);
    } else {
      body.temperature = 0.7;
    }

    let fullText = '';
    let fullThinking = '';
    let pending = '';
    let seen = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const settle = (text: string | null, thinkingOut: string | null, done: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ text, thinking: thinkingOut, done });
    };

    timer = setTimeout(() => {
      console.warn('[llmChatStream] timeout');
      try { xhr.abort(); } catch (e) { console.warn('[llmChatStream] abort err', e); }
      settle(fullText.trim() || null, fullThinking.trim() || null, false);
    }, 120000);

    const processChunk = (chunk: string) => {
      pending += chunk;
      const parts = pending.split('\n');
      pending = parts.pop() ?? '';
      for (const line of parts) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          const delta = json?.choices?.[0]?.delta;
          if (!delta) continue;

          const reasoning = delta.reasoning_content;
          if (typeof reasoning === 'string' && reasoning) {
            fullThinking += reasoning;
            onThinking?.(reasoning);
          }

          const content = delta.content;
          if (typeof content === 'string' && content) {
            fullText += content;
            onDelta(content);
          }
        } catch (e) {
          // 忽略非 JSON 行
        }
      }
    };

    xhr.onprogress = () => {
      try {
        const text = xhr.responseText || '';
        if (text.length <= seen) return;
        const chunk = text.slice(seen);
        seen = text.length;
        processChunk(chunk);
      } catch (e) { console.warn('[llmChatStream parse]', e); }
    };

    xhr.onload = () => {
      try {
        const text = xhr.responseText || '';
        if (text.length > seen) {
          processChunk(text.slice(seen));
          seen = text.length;
        }
      } catch (e) { console.warn('[llmChatStream final]', e); }
      // 安卓上 abort 可能 onerror/onabort/onload 都触发：settled 锁保证只算一次，
      // 三个口子都查 ctl.aborted——用户手动停止时半句残留一律不作数
      if (ctl?.aborted) { settle(null, null, false); return; }
      if (xhr.status >= 200 && xhr.status < 300) {
        settle(fullText.trim() || null, fullThinking.trim() || null, true);
      } else {
        console.error('[llmChatStream] HTTP', xhr.status);
        settle(null, null, false);
      }
    };

    xhr.onerror = () => {
      console.error('[llmChatStream] network error');
      if (ctl?.aborted) { settle(null, null, false); return; }
      // 带半句残留的中断：done=false，由调用方决定重试还是保留
      settle(fullText.trim() || null, fullThinking.trim() || null, false);
    };
    xhr.onabort = () => {
      console.warn('[llmChatStream] aborted');
      if (ctl?.aborted) { settle(null, null, false); return; }
      settle(fullText.trim() || null, fullThinking.trim() || null, false);
    };

    try {
      xhr.send(JSON.stringify(body));
    } catch (e) {
      console.error('[llmChatStream] send', e);
      settle(null, null, false);
    }
  });
}
