# LXFamework 开发环境

Windows 与 macOS 使用相同 npm 命令。仓库只检测环境，不安装系统软件；本机路径和登录信息不提交。

| 用途 | 环境 |
| --- | --- |
| TypeScript、工具与单测 | Node.js 24.x，项目依赖用 npm ci 还原 |
| 编辑资源 | LayaAirIDE 3.4.1 |
| 构建与引擎验证 | LayaAir CLI 3.4.1，Edge/Chrome/Chromium |
| Luban 表生成 | .NET Runtime 8，仓库已固定 Luban 工具 |

官方入口：[LayaAir](https://layaair.com/3.x/doc/basics/developmentEnvironment/download/)、[LayaAir CLI](https://github.com/layabox/layaair-cli)、[Node.js](https://nodejs.org/en/download)、[.NET 8](https://dotnet.microsoft.com/en-us/download/dotnet/8.0)。

```shell
cd LayaProject
npm ci
npm run doctor
```

`doctor` 检查完整开发环境；只查工程配置用 `npm run check:project`。非标准位置可设置 `LAYAAIR_INSTALL_DIR`、`LAYAAIR_IDE_HOME`、`BROWSER_PATH`。Python 和额外的 Codex CLI 评测环境不再是项目依赖。

Codex 可以从仓库根或工程目录启动；模型和推理强度由用户选择。[公共配置](../.codex/config.toml) 不指定模型。按 [开发工作流](LXFamework-Codex-Workflow.md) 选择相关检查，不把环境检查自动扩展为完整发布验收。
