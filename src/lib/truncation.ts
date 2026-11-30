/**
 * 统一的文本截断口径。
 *
 * 目的：把原先散落在 taskParser / reportGenerator / ExecutionSteps / replyDigest /
 * approvalDiff / dashboardConfig 等处的魔法数字收敛到一处，避免「改一处、漏一处」、
 * 也让预览上限与报告 digest 预算有一个可审计的单一来源。
 *
 * 说明：本次只收敛「前端可展示/报告摘要」相关的口径；各业务自身更细的字段级截断
 * （如标题 42 字、单元格 120 字）仍保留在各自模块，属于字段语义、非通用口径。
 */
export const TRUNC = {
  /** 工具调用参数在 UI 上的预览上限（字符）——apply/patch 类 args 可能是整段 YAML */
  UI_TOOL_ARGS_PREVIEW: 4000,
  /** 工具返回结果在 UI 上的预览上限（字符） */
  UI_TOOL_RESPONSE_PREVIEW: 5000,
  /** 单条工具结果摘要上限（用于报告 digest 的一行摘要） */
  TOOL_SUMMARY: 240,
  /** 报告 digest 的总字符预算——防止长会话（turn × tool × subagent 无界累加）喂爆 LLM */
  DIGEST_MAX: 16000,
} as const;

/**
 * 将文本裁剪到 `max` 字符；超限时保留头部并追加省略号。
 * 返回 `truncated` 便于调用方追加「…（已截断，共 N 字符）」等提示。
 */
export function clampText(
  text: string,
  max: number,
  ellipsis = '…',
): { text: string; truncated: boolean } {
  if (!text || text.length <= max) {
    return { text: text ?? '', truncated: false };
  }
  return { text: `${text.slice(0, max)}${ellipsis}`, truncated: true };
}
