# Lessons

## Herdr 快捷键“全部消失”：整份 `keys.json` 被部署脚本覆盖

**日期**：2026-11-27
**场景**：本机 Herdr 从 Orca 布局切回后，`Cmd-T`、`Cmd-P`、`Cmd-D`、`Cmd-W`、`Cmd-1…9`、`Ctrl-1…9` 等默认快捷键都不再响应；应用本身没有报错，界面也正常。

**症状**

- Herdr 能正常显示 Orca 布局和所有终端，`herdr-app status` 的 `errors` 为空。
- 只有 Orca 布局自己的键位（`layout:orca`）还能用，例如 `Cmd-N` 新建 space、`Cmd-Shift-A` 切换 Agents。
- 打开 Keybindings 帮助面板只有几十条，不是完整的默认键位表。

**直接原因**

`~/.config/herdr-app/keys.json` 被整份替换成了仓库里的 `keys.json`。仓库文件只是“Orca 额外需要覆盖的键位”，不是完整的用户键位表；Herdr 的 `keys.json` 是整份生效，不是与默认键位合并。

**证据链**

```text
~/.config/herdr-app/keys.json                 2026-11-27 05:10:02   15 条
~/.config/herdr-app/keys.json.before-orca     2026-11-17 22:14:07   69 条
仓库 keys.json                              2026-11-27 04:54:05   15 条，与上面完全一致
```

- 覆盖前文件只有 `global` 4 条、`terminal` 1 条、`layout:orca` 10 条。
- 完整备份有 `global` 57 条、`terminal` 11 条，合计 69 条。
- 会话记录里 2026-11-27 05:10 前后的部署命令包含 `cp keys.json "$H/keys.json"`，把仓库里的增量键位表复制到了 Herdr 主目录。
- 同一轮部署中，`data/folders.json` 有单独备份，mods 用 `rsync` 同步，而 `keys.json` 没有做读-改-写或合并保护。

**修复**

1. 先把现场备份为 `keys.json.broken-<timestamp>`。
2. 用 `keys.json.before-orca` 作为完整基底，逐节合并当前文件的 Orca 键位；同键冲突时以当前 Orca 绑定为准。
3. 写回后确认 83 条键位、`herdr-app status` 的 `errors` 为空，并打开 Keybindings 面板和截图检查。

恢复后的结构：

```text
global        61
terminal      12
layout:orca   10
总计          83
```

**误判与更正**

- 误判为 Herdr 升级后重置了键位：实际升级不会把 69 条默认键位删到 15 条，且升级后未被编辑的 `keys.json` 会自动获得新版默认值。
- 误判为 Orca 布局本身有问题：布局只决定 `layout:orca` 段何时生效，不会删除 `global` 和 `terminal` 段。
- 误判为退出/重启应用导致：终端和布局都保持正常，只有键位表变短，说明问题是文件内容被替换。

**防复发规则**

- 部署 Orca 时禁止 `cp keys.json ~/.config/herdr-app/keys.json`；必须读入现有文件，只增加或更新目标键位，再原子写回。
- 覆盖前先备份，并验证 `global`、`terminal` 和 `layout:orca` 三段都存在。
- 部署后检查键位总数没有明显下降，并用 `herdr-app status` 确认 `errors` 为空。
- `README.md` 和 `RECIPE.md` 已写明“merge”，但命令执行者仍需遵守；脚本层面应加入保护，而不是只依赖文档。

**快速复查**

```sh
python3 - <<'PY'
import json
from pathlib import Path

keys = json.loads((Path.home() / ".config/herdr-app/keys.json").read_text())
print({name: len(section) for name, section in keys.items()})
print("cmd-t:", keys["global"].get("cmd-t"))
print("orca cmd-n:", keys["layout:orca"].get("cmd-n"))
PY
```

输出应至少包含 `global`、`terminal`、`layout:orca` 三段；`cmd-t` 为 `tab.new`，`layout:orca` 的 `cmd-n` 仍为 `my-tabs.new-space`。

## 跨设备设计

**整个项目默认本地优先。跨设备展示、排序和默认选择都先考虑当前设备，保留用户明确指定的远程目标。**
- 2026-12-29：`b1cda12` 的 Global Workspace 合并同名工作区，优先选中本机并将本机 Tab 排在前面。
- 2026-12-29：`mods/usage-limits/lib/sync.js` 按消费全局排序，导致 elm 的 $0.13 排在本机 $206.2+ 前。底栏与悬浮详情改为仅在远程设备之间按消费排序。
- 检查方式：运行 `node mods/my-tabs/check.cjs && node mods/usage-limits/check.cjs`，确认远程先返回或消费更低时，本机仍排第一。
- Seen 1×（2026-12-29）
