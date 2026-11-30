export interface SessionTitleDisplay {
  /** 置顶显示的核心对象/告警名/卡片名 */
  primary: string;
  /** 提取到的命名空间（用于第二行元信息） */
  namespace?: string;
}

const KNOWN_NAMESPACES = [
  'biz-test',
  'demo-business',
  'monitoring',
  'kagent',
  'kube-system',
  'kube-public',
  'kube-node-lease',
  'observability',
  'default',
];

/**
 * 纯前端展示用：精简会话标题（不改原始 title），剥离冗长固定前缀，尽量提取核心对象/告警名置顶，
 * 并把识别到的命名空间单独返回（供第二行 `相对时间 · 命名空间` 使用）。
 */
export function formatSessionDisplay(rawTitle: string): SessionTitleDisplay {
  const original = (rawTitle || '').trim();
  let t = original;
  if (!t) return { primary: '未命名会话' };

  // 剥离冗长固定前缀
  t = t.replace(/^收到告警[：:]\s*/, '');
  t = t.replace(/^告警\s*[·:：]\s*/, '');
  t = t.replace(/^请针对监控仪表盘卡片\s*/, '');
  t = t.replace(/^请只读巡检\s*/, '');

  // 命名空间提取
  const nsFromText = t.match(/(?:命名空间|namespace|ns)\s*[:：]?\s*([a-z0-9][a-z0-9-]{1,})/i);
  const nsFromSlash = t.match(/([a-z0-9][a-z0-9-]{1,})\s*\/\s*[a-z0-9]/i);
  const nsKnown = KNOWN_NAMESPACES.find((ns) =>
    new RegExp(`(^|[^a-z0-9-])${ns}([^a-z0-9-]|$)`, 'i').test(t),
  );
  const namespace = (nsFromText && nsFromText[1]) || (nsFromSlash && nsFromSlash[1]) || nsKnown;

  // 核心对象提取：优先【卡片标题】> CamelCase 告警名 > 连字符对象
  let primary = '';
  const bracket = t.match(/【([^】]{1,60})】/);
  if (bracket) {
    primary = bracket[1].trim();
  } else {
    const camel = t.match(/\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b/); // NodeClockSkewDetected / BusinessPodCrashLooping / CrashLoopBackOff
    const hyphen = [...t.matchAll(/\b([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/g)]
      .map((m) => m[1])
      .find((v) => v !== namespace && !KNOWN_NAMESPACES.includes(v)); // demo-biz 等（排除命名空间）
    if (camel) primary = camel[1];
    else if (hyphen) primary = hyphen;
    else primary = t;
  }

  primary = primary.replace(/[\s，,。.;；:：、]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!primary || primary === namespace) {
    primary = t.replace(/\s+/g, ' ').trim() || original;
  }
  const chars = Array.from(primary);
  if (chars.length > 32) primary = `${chars.slice(0, 32).join('')}…`;

  return { primary, namespace };
}
