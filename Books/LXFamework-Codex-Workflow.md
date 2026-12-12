# LXFamework Codex 开发工作流

公共规则在仓库根 [AGENTS.md](../AGENTS.md)，领域知识在 [.agents/skills](../.agents/skills/)。从仓库根或 `LayaProject/` 启动均可发现公共规则。模型、推理强度和客户端版本由开发者选择，项目不运行额外模型评测。

## 开发入口

npm 命令在 `LayaProject/` 运行；环境准备见 [开发环境](LXFamework-Environment.md)。命名游戏执行：

```shell
npm run game:create -- --name "游戏原名" --id english-game-name
```

游戏目录只生成代码目录和短 AGENTS，不预建记忆库或空 Skills。需要游戏专属 Skill 时再创建其 `.agents/skills/`；从该游戏目录启动时叠加公共与游戏规则。`src/game/logic/` 保留为可调用示例库。

## 日常工作

给出期望行为和必要限制即可。Codex 按用户授权修改当前项目，包括公共框架文件；manifest 和 lock 只描述可选同步来源，不设上下游开发审批。新公共抽象需有真实消费者，具体归属见 [归属判定](../LayaProject/docs/ownership-decisions.md)。

只读取相关实现和领域文档，不要求检索项目记忆、选择流程等级、生成固定变更契约或调用额外代理。可复用的引擎注意事项在 [版本笔记](../LayaProject/docs/engine-notes.md)，历史通过 Git 查询。

## 自动规划与机器可读结果

```sh
npm run codex:plan -- src/framework/presentation/ui/SceneUI.ts
npm run --silent codex:plan -- --json
npm run codex:check -- src/framework/domain/RewardedVideo.ts
npm run --silent codex:check -- --engine --json
```

- plan 只生成建议。check 执行去重后的 npm 脚本，默认把真实构建列在 deferred。`--engine` 将已建议的引擎验证纳入执行。不会自动启动小游戏开发者工具、上传或提交。
- 指定路径时无需 Git，接受工程相对路径、以 LayaProject/ 开头的仓库路径和仓库内绝对路径。省略时读取已暂存、未暂存及未忽略的新文件。无 Git 时需显式传路径。可在编写文件之前调用。
- 机器消费时加 `npm run --silent` 和 `--json`。schemaVersion 为 1。files 是输入，skills 对应 .agents/skills 下目录，selected 和 deferred 区分已选择与另行验收项。results 包含执行状态、耗时、退出码，失败附最多 4000 字符输出。外发报告前应检查路径和日志中的敏感信息。
- outcome 的 planned 表示尚未执行，passed 表示所选检查通过，review-required 表示尚有人工项或引擎验证，no-changes 表示没有差异。上述情况退出码均为 0。failed 退出码 1，命令或输入错误为 2。自动发布必须检查 outcome 且另行验证平台目标。
- 分类基于路径，无法判断行为是否真的受影响。需要时追加特定功能、资产或设备验证。重复构建可复用当前输入的证据。详细接口见[通用运行时与发布验收](../LayaProject/docs/production-workflow.md)。

## 验证选择

| 改动 | 必要检查 |
| --- | --- |
| 文档、注释、Skills | 差异与相关链接；不调用模型 |
| TS 类型/行为 | typecheck；行为改动跑相关测试 |
| 依赖边界 | check:architecture |
| 资产引用、发布收集 | 对应资产检查；`.ls/.lh` 解析用 validate:assets:laya |
| Laya 加载、销毁、渲染 | 相关真实 Headless 探针 |
| 跨模块回归 | verify |
| 正式发布 | verify:release |

故障定位可先做定向复现；相关输入未变时复用已通过证据。组合命令包含的检查不重复执行。性能预算配置检查只验证配置，真实表现仍需引擎或设备证据。具体 Headless 命令见 [验证说明](../.agents/skills/laya-headless/references/verification.md)。

框架同步是可选工具，见 [同步说明](../LayaProject/docs/framework-distribution.md)。同步 Workflow 仅支持手动触发，不作为普通开发和发布门禁。

## 资源诊断与浏览器回归

默认保留 PNG 和 JPG/JPEG 原图。用 `audit:textures` 评估尺寸、显存和重复文件。格式或画质调整由具体项目决定。见[资源、界面与发布验收](../LayaProject/docs/quality-gates.md)。`codex:check -- --engine` 按变更范围在本轮 Web 构建成功后追加视口矩阵和输入测试。需要发布报告时使用 `release:doctor`，其完整验收覆盖发布检查，不必叠加 `verify:release`。
