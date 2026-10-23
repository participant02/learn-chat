// ---------- 类型 ----------

import { Companion } from './companions';

export interface ChatMessage {
  id: string;
  role: 'user' | 'companion';
  text: string;
  ts: number;
  kind?: 'chat' | 'proactive';
  proactiveType?: 'greeting' | 'followup' | 'emotion' | 'silence' | 'anniversary' | 'timer';
  status?: 'pending' | 'hugged' | 'later';
  /** AI 思考链（reasoning_content），仅 companion 消息有 */
  thinking?: string;
  /** AI 弹给你的选择题（底部弹层），点选项即作为你的回复发送 */
  poll?: { question: string; options: string[] };
  /** 用户发的图片（本地文件 URI，发送时现读 base64 喂多模态模型） */
  images?: string[];
  /** 同一次回复拆出的连发气泡共享一个 group，用于隐藏重复头像 */
  group?: string;
}

export interface Memory {
  id: string;
  title: string;
  detail: string;
  category: 'event' | 'like' | 'date' | 'note';
  createdAt: number;
  followUpAt?: number; // 到点主动追问
  followUpDone?: boolean;
}

export interface MoodEntry {
  date: string; // YYYY-MM-DD
  mood: 'great' | 'good' | 'ok' | 'low' | 'bad';
  note?: string;
}

export interface CareSettings {
  quiet: boolean;
  level: 'low' | 'medium' | 'high';
  morningHour: number;
  nightHour: number;
  emotionCare: boolean;
  /** 勿扰开始（小时 0-23）；与 dndEnd 支持跨午夜（如 23 → 8）。老数据可能没有，读取处用 ?? 兜底 */
  dndStart?: number;
  /** 勿扰结束（小时 0-23） */
  dndEnd?: number;
}

/** 一次对话（会话）：拥有独立的人设与消息记录 */
export interface Conversation {
  id: string;
  title: string;
  companion: Companion;
  createdAt: number;
  lastTs: number;
  messages: ChatMessage[];
  /** 滑出窗口的旧对话滚动摘要（Compact）：与近期原文窗口无缝接力，长聊不失忆 */
  compactSummary?: string;
  /** 已并入 compactSummary 的 messages 原始下标（0..compactedCount-1 已压缩，之后为未压缩原文） */
  compactedCount?: number;
}

export const DEFAULT_SETTINGS: CareSettings = {
  quiet: false,
  level: 'medium',
  morningHour: 8,
  nightHour: 22,
  emotionCare: true,
  dndStart: 23,
  dndEnd: 8,
};
