# Remote File

本机和远程终端中的 JSON、JSONC、MD、Markdown、MDX、MDX3 默认使用 Herdr 内置 files-open-with 右侧只读预览。远程其他扩展名也可配置成 "files-open-with"。内置预览不跳转到行号。
在 Herdr 远程终端中用 Cmd/Ctrl 点击可识别的文件路径。插件在来源窗格右侧运行远端 CLI，不下载文件。其他远程文本默认使用 less。MDX 采用静态预览，不加载项目依赖或运行 JavaScript。原版 glow 默认配置会自动切换至内置预览。按 q 退出默认查看器。

编辑**显示窗口的机器**上的 `~/.config/herdr-app/mods/remote-file/mod.json`，在 `settings.viewers` 里按小写扩展名配置命令。部署会保留已安装的 mod.json。例如增加以下一项即可用只读 Vim 查看 Python 文件。

```json
"py": ["vim", "-R", "-u", "NONE", "-i", "NONE", "+{line}", "--", "{path}"]
```

参数数组中必须包含独立的 `{path}`。可用 `{line}`、`{column}`，缺省均为 1。只配置可信的查看命令，避免将路径拼进 shell 脚本。设某个扩展名为 null 可跳过它。删除 `*` 可只处理指定类型。命令需安装在来源机器上。

支持绝对路径、~/、相对当前目录的路径、file:/// 和 Herdr 识别的行号后缀。纯文件名请写成 ./README.md。自定义布局需在根节点的 link_handlers 数组中包含 remote-file。
