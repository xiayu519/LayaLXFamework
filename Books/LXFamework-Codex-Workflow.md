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
