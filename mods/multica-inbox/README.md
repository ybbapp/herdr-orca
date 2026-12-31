# Multica Inbox

Orca 的底栏插件。Herdr 运行并加载该布局时，每 20 秒在本机调用 Multica CLI，无需打开网页。只使用本机登录信息。Mod Settings → Multica Inbox 提供 Toast、macOS 通知、共享本机收件箱、显示远端和远端提醒开关。远端提醒默认关闭，打开后仅对收到的新消息使用本机启用的 Toast 和系统通知。Webhook 始终只转发本机消息。

本机优先，其他已连接主机按名称排列。源设备每 20 秒写入 data/multica-inbox.json，包含本机未读标题、摘要、链接和标识，不含登录凭据。接收端每 20 秒只读获取，超过 90 秒的快照会被忽略。远端仅提供网页链接，不能在插件中标为已读或归档。计数按主机相加，同一账号在两台设备登录可能重复计数。

首次成功读取每个工作区时只显示未读数。后续按工作区和通知 ID 去重，保留所有当前未读和最近 500 个历史 ID。每 5 分钟更新工作区清单，期间也会合并 count 返回的工作区。没有可用的本机和远端收件箱时隐藏按钮。

点击底栏信封打开当前快照。点击标题打开 Issue，Read 和 Archive 会影响同一 Issue 的全部通知。关闭重开可查看最新列表。

## 安装

在项目根目录运行 `./deploy.sh multica-inbox` 安装插件。仓库的 `layouts/orca.json` 已包含入口。已有布局默认不会被部署脚本覆盖。在需要提醒的机器上运行以下命令，仅在 live-ports 前插入一个底栏块。随后重新加载 Orca 布局。

```sh
python3 - <<'PY'
from pathlib import Path
import json, os, shutil, time
p = Path(os.environ.get("HERDR_APP_HOME") or Path.home()/".config/herdr-app")/"layouts/orca.json"
data = json.loads(p.read_text())
def insert(node):
    if node.get("id") == "status-row":
        blocks = node["children"]
        if any(b.get("content", {}).get("mod") == "multica-inbox" for b in blocks):
            return False
        pos = next((i for i,b in enumerate(blocks) if b.get("id") == "live-ports"), len(blocks))
        blocks.insert(pos, {"id":"multica-inbox","type":"block","content":{"mod":"multica-inbox"},"size":{"px":60}})
        return True
    return any(insert(c) for c in node.get("children", []))
if insert(data):
    shutil.copy2(p, p.with_suffix(".json.bak-" + str(time.time_ns())))
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
PY
```

## 本机配置

Mod Settings 的设置优先于下方独立配置。默认启用 Herdr Toast 和 macOS 通知，优先使用用户目录的 Herdr Notifier.app，其次使用 terminal-notifier。需要允许该应用发送系统通知。网页地址默认读取 `~/.multica/config.json` 的 `app_url`。自托管时可指定网页根地址。

可选配置文件 `~/.config/herdr-app/multica-inbox.json`，修改后重新加载插件。不要把密钥放在共享布局或仓库里。

```json
{
  "bin": "/opt/homebrew/bin/multica",
  "appUrl": "https://multica.example.com",
  "toast": true,
  "desktop": true
}
```

默认不转发。只有明确添加 `"webhook": {"format":"ntfy","url":"https://ntfy.example.com/topic"}` 后才会用 curl POST 新消息。支持 ntfy、feishu（文本机器人）、bark（含设备密钥的推送地址）和 json，仅支持 HTTPS。请使用可信地址，接收方会看到标题、摘要和链接，json 还包含工作区与通知 ID。curl 参数可能被本机进程查看。每条通知只尝试一次，失败不重发。关闭网页不影响轮询，退出 Herdr 后暂停。
