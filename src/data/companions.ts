// 创建伙伴时不再选择「性格 / 关系」，改为输入一段「想让 AI 知道的记忆」
export interface PersonaDef {
  key: string;
  label: string;
  desc: string;
  defaultName: string;
  avatar: string;
  color: string;
}

export const PERSONAS: PersonaDef[] = [
  {
    key: 'gentle',
    label: '温柔',
    desc: '轻声细语，永远先接住你的情绪',
    defaultName: '暖暖',
    avatar:
      'https://g.cdn.meoo.host/f9vdho0reyl9/ai-images/avatar-gentle.png?auth_key=7c2fc75b7255c9172502a5baf024ebc4f952e88e9215ee656b1371b9991ec7dc',
    color: '#F5B942',
  },
  {
    key: 'lively',
    label: '活泼',
    desc: '元气满满，能把阴天聊成晴天',
    defaultName: '跳跳',
    avatar:
      'https://g.cdn.meoo.host/f9vdho0reyl9/ai-images/avatar-lively.png?auth_key=1a780a82af27cd48c04aeb7579b64a726804bce5f7f3ad1ea4712f7db9ec00e6',
    color: '#F97362',
  },
  {
    key: 'calm',
    label: '沉稳',
    desc: '不多话，但每一句都稳稳接住你',
    defaultName: '阿宁',
    avatar:
      'https://g.cdn.meoo.host/f9vdho0reyl9/ai-images/avatar-calm.png?auth_key=3b1bf4b31238da989aaeefa24dd2c6029e4fe0a3d4a5d8f1b548eae9f4f25c16',
    color: '#7FA8E0',
  },
  {
    key: 'witty',
    label: '毒舌',
    desc: '嘴上嫌弃你，心里全是关心',
    defaultName: '皮蛋',
    avatar:
      'https://g.cdn.meoo.host/f9vdho0reyl9/ai-images/avatar-witty.png?auth_key=9bf00b0eecd6b41797cdc5133b64b1d32fbfa9bc63c7dadcb67ff9d28f87b355',
    color: '#B28FD9',
  },
];

export interface Companion {
  name: string;
  /** 远程 URL（string）或本地资源（require，number） */
  avatar: string | number;
  /** 创建时输入：想让 AI 知道的记忆/背景（非必填），每次注入 system prompt 最前 */
  background?: string;
}

/** 默认伙伴：用户没起名/没选头像时的兜底形象 */
export const DEFAULT_COMPANION: Companion = {
  name: '小雪',
  avatar: require('../../assets/companion-avatar.jpg'),
};

/** 旧数据消毒：字面 "null"/"undefined"/空名字、缺头像 → 回退默认（老版本存储污染过） */
export function sanitizeCompanion(c: Companion | null | undefined): Companion {
  const name = c?.name?.trim();
  return {
    name: name && name !== 'null' && name !== 'undefined' ? name : DEFAULT_COMPANION.name,
    avatar: c?.avatar ?? DEFAULT_COMPANION.avatar,
    background: c?.background,
  };
}
