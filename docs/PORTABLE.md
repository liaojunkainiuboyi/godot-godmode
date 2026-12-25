# Godot Godmode R4 · Start here / 快速开始

This portable MCP includes Node.js, the native host, the Godot bridge and R4 guides. No Git clone, Node.js, npm, Go or separate Skill installation is required. Install your own compatible Godot 4 editor for engine tasks. Use a trusted project.

便携包内置 Node.js、原生宿主、Godot 桥接插件和 R4 操作指南。解压到固定目录即可配置 MCP。操作游戏工程仍需要本机 Godot。Skill 可选，无需重复安装。

## 1. Extract / 解压

Windows x64 uses ZIP. Linux x64 and Apple Silicon macOS use tar.gz. On Unix, extract using `tar -xzf <archive>` to keep the executable permission. Open a terminal in the extracted folder. The Windows example uses PowerShell. No administrator account is needed.

请先解压，再从解压后的目录打开终端。macOS 包没有 Apple Developer ID 签名或公证。请先核对发布页的 SHA-256。若系统拦截，请按本机安全策略处理。首次运行会在用户缓存目录校验并解包运行时。

## 2. Check and connect / 自检与接入

Windows PowerShell

```powershell
.\godot-pipeline-host.exe --self-check
.\godot-pipeline-host.exe --mcp-config
.\godot-pipeline-host.exe --codex-config
```

Linux / macOS

```sh
./godot-pipeline-host --self-check
./godot-pipeline-host --mcp-config
./godot-pipeline-host --codex-config
```

Expect `"ok":true` and `"embedded":true`. Use **one** configuration output. Merge the server entry into the client's existing configuration. The commands print your absolute path and do not write to your settings. Reconnect after configuration. If you move the folder, update the path.

自检通过后，反重力等 JSON 客户端选用 `--mcp-config`，Codex 选用 `--codex-config`。只合并 godot-pipeline 服务项，保留其他设置。命令只打印配置，不修改配置文件。不要把整个 JSON 粘到已有的 mcpServers 里面。保存后重连。没有参数时程序会等待 MCP 标准输入，这是正常行为。

## 3. Check R4 / 验证 R4

Ask your assistant to call `godot_project` with the actual `project_path`, `op="catalog"` and `options={"query":"游戏为什么这么卡"}`. Expect `search_revision=4` and a suggested workflow. The built-in help starts at `godot://guide/quickstart`.

若引擎未被发现，请在 MCP 的 env 里加入 GODOT_BIN 并填写 Godot 可执行文件的绝对路径。实时编辑需要在目标工程启用插件。以下命令会修改指定工程，仅对自己授权的工程执行。将路径换成实际项目根目录。

```powershell
.\godot-pipeline-host.exe install --project-path "D:\Games\MyProject"
```

```sh
./godot-pipeline-host install --project-path "/path/to/MyProject"
```

The optional install step copies the editor bridge to the specified project and enables it. Reopen the project and use `godot_doctor` to check the connection. Restrict permissions with `GP_PROFILE=read` if only inspection is required. The default full profile can edit projects and run code. Platform-specific tools for C#, Blender and exports are separate.

[Source and documentation](https://github.com/liaojunkainiuboyi/godot-godmode)
