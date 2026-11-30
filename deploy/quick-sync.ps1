param(
  [string]$TargetHost = $env:KUBESIGHT_SSH_HOST
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($TargetHost)) {
  Write-Host "用法: powershell -ExecutionPolicy Bypass -File .\deploy\quick-sync.ps1 -TargetHost user@<node-ip>" -ForegroundColor Yellow
  Write-Host "也可提前设置环境变量: `$env:KUBESIGHT_SSH_HOST = 'user@<node-ip>'" -ForegroundColor Yellow
  exit 1
}

$ProjectRoot = Split-Path -Parent $PSScriptRoot

Write-Host "==> [1/3] 本地检查与构建生产包..." -ForegroundColor Cyan
Push-Location $ProjectRoot
try {
  npm test
  npm run lint
  npm run build
} finally {
  Pop-Location
}

Write-Host "==> [2/3] 上传静态包、鉴权服务与 Nginx 网关配置至 $TargetHost..." -ForegroundColor Cyan
$nginxConf = [System.IO.File]::ReadAllText("$PSScriptRoot\nginx-configmap.yaml").Replace("`r`n", "`n")
[System.IO.File]::WriteAllText("$PSScriptRoot\nginx-configmap.yaml", $nginxConf, (New-Object System.Text.UTF8Encoding($false)))
$authYaml = [System.IO.File]::ReadAllText("$PSScriptRoot\kubesight-auth.yaml").Replace("`r`n", "`n")
[System.IO.File]::WriteAllText("$PSScriptRoot\kubesight-auth.yaml", $authYaml, (New-Object System.Text.UTF8Encoding($false)))
ssh -o StrictHostKeyChecking=no $TargetHost "rm -rf /tmp/kubesight-dist /tmp/nginx-configmap.yaml /tmp/kubesight-auth.yaml"
scp -o StrictHostKeyChecking=no -r "$ProjectRoot\dist" "${TargetHost}:/tmp/kubesight-dist"
scp -o StrictHostKeyChecking=no "$PSScriptRoot\nginx-configmap.yaml" "${TargetHost}:/tmp/nginx-configmap.yaml"
scp -o StrictHostKeyChecking=no "$PSScriptRoot\kubesight-auth.yaml" "${TargetHost}:/tmp/kubesight-auth.yaml"

Write-Host "==> [3/3] 应用配置并热更新 KubeSight Auth 与 UI Pod..." -ForegroundColor Cyan
ssh -o StrictHostKeyChecking=no $TargetHost 'sudo kubectl apply -f /tmp/kubesight-auth.yaml && sudo kubectl rollout status deploy/kubesight-auth -n kagent --timeout=60s && sudo kubectl apply -f /tmp/nginx-configmap.yaml && sudo mkdir -p /opt/kubesight-ui/dist && sudo find /opt/kubesight-ui/dist -mindepth 1 -delete && sudo cp -r /tmp/kubesight-dist/. /opt/kubesight-ui/dist/ && sudo find /opt/kubesight-ui/dist -type d -exec chmod 0755 {} + && sudo find /opt/kubesight-ui/dist -type f -exec chmod 0644 {} + && sudo kubectl rollout restart deploy/kubesight-ui -n kagent && sudo kubectl rollout status deploy/kubesight-ui -n kagent --timeout=60s'

Write-Host "✅ KubeSight 已成功更新发布！" -ForegroundColor Green
