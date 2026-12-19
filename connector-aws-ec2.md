# AWS EC2 连接器 (`aws-ec2`)

通过本机 OpenSSH (`ssh.exe` / `scp.exe`) 与本机操作员预置公钥安全连接已登记的 AWS EC2 服务器，供牛马工厂所有员工统一执行只读体检、白名单工作区部署、受控脚本运行与 `sox-bot` 状态巡检。

## 配置文件（不进版本库）

本机配置保存在 `%LOCALAPPDATA%\OxFactory\AwsEc2\config.json`：
- 仅保存主机别名、IP、用户名、私钥本地路径引用、白名单服务名与白名单本地工作区映射；
- **严禁写入任何 API Secret、密码或私钥正文**；
- `sync-workspace` 自动排除 `.git`、`node_modules`、`.env*`、`cred.json`、`*.pem` 及密钥类文件；
- 所有标准输出均做脱敏清洗，绝不回显密钥。

## 员工调用示例

```bash
# 1. 列出已登记主机与白名单工作区
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action hosts

# 2. 服务器连通性、资源与币安 fapi 延迟体检
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action health --json '{"host":"tokyo"}'

# 3. 列出远端已部署应用与守护服务状态
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action list-apps --json '{"host":"tokyo"}'

# 4. 同步白名单工作区到远端（返回 SHA-256 回执）
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action sync-workspace --json '{"host":"tokyo","workspace":"sox-bot"}'

# 5. 运行 sox-bot 检查（test | paper-live | live-dry-run，绝不发实盘单）
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action sox-bot-check --json '{"host":"tokyo","mode":"paper-live"}'

# 6. 查看/重启白名单守护服务
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action service-status --json '{"host":"tokyo","service":"sox-bot","lines":50}'
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id aws-ec2 --action service-restart --json '{"host":"tokyo","service":"sox-bot"}'
```
