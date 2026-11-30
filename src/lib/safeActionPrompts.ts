export function buildRestartWorkloadPrompt(
  kind: 'Deployment' | 'StatefulSet',
  namespace: string,
  name: string,
  timestampIso = new Date().toISOString(),
): { prompt: string; title: string } {
  const resourceType = kind === 'StatefulSet' ? 'statefulset' : 'deployment';
  const patch = JSON.stringify({
    spec: {
      template: {
        metadata: {
          annotations: {
            'kubectl.kubernetes.io/restartedAt': timestampIso,
          },
        },
      },
    },
  });

  return {
    title: `安全重启 · ${namespace}/${name}`,
    prompt: [
      `请对命名空间 ${namespace} 下的 ${kind} \`${name}\` 执行滚动重启（经人工审批门控执行）：`,
      `1. 先简要确认该 ${kind} 当前状态；`,
      `2. 直接调用 \`k8s_patch_resource\`（resource_type="${resourceType}", namespace="${namespace}", resource_name="${name}"），使用如下 patch 触发滚动重启并等待人工审批：`,
      `\`${patch}\``,
      `3. 审批放行后复查 Pod 滚动重建是否就绪。`,
    ].join('\n'),
  };
}

export function buildScaleWorkloadPrompt(
  kind: 'Deployment' | 'StatefulSet',
  namespace: string,
  name: string,
  currentReplicas: number,
  targetReplicas: number,
): { prompt: string; title: string } {
  const safeTarget = Math.max(0, Math.min(100, Math.floor(targetReplicas)));
  const resourceType = kind === 'StatefulSet' ? 'statefulset' : 'deployment';
  const patch = JSON.stringify({ spec: { replicas: safeTarget } });

  return {
    title: `调副本 · ${namespace}/${name} (${currentReplicas}→${safeTarget})`,
    prompt: [
      `请将命名空间 ${namespace} 下的 ${kind} \`${name}\` 副本数从 ${currentReplicas} 调整为 ${safeTarget}（经人工审批门控执行）：`,
      `1. 先简要核对当前副本与健康状态；`,
      `2. 直接调用 \`k8s_patch_resource\`（resource_type="${resourceType}", namespace="${namespace}", resource_name="${name}"），使用如下 patch 并等待人工审批：`,
      `\`${patch}\``,
      `3. 审批放行后确认最新就绪副本数是否达到 ${safeTarget}。`,
    ].join('\n'),
  };
}

export function buildDeletePodPrompt(
  namespace: string,
  name: string,
  statusHint?: string,
): { prompt: string; title: string } {
  return {
    title: `重建 Pod · ${namespace}/${name}`,
    prompt: [
      `请安全删除卡死或异常的 Pod \`${namespace}/${name}\`（${statusHint ? `当前状态：${statusHint}，` : ''}经人工审批门控执行，删除后由其所属控制器自动重建）：`,
      `1. 先简要确认该 Pod 当前状态及所属控制器；`,
      `2. 直接调用 \`k8s_delete_resource\`（resource_type="pod", namespace="${namespace}", resource_name="${name}"）发起删除并等待人工审批；`,
      `3. 审批放行后复查新 Pod 是否恢复 Running。`,
    ].join('\n'),
  };
}
