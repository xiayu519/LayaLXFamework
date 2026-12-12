# LXFamework

回答和注释用中文，标识、命令、路径和日志保持原样。按用户授权完成任务；评审请求只读，不因公共文件、上游或下游身份增加审批。保留已有改动，commit/push 由用户决定。

LayaAir 3.4.1 工程在 `LayaProject/`，npm 命令在该目录运行。公共 Skills 在根 `.agents/skills/`，只读取相关领域知识。模型与推理强度由用户选择，不运行额外模型评测。

- `src/framework/` 不依赖 game；运行时模块经 `lx`，契约、基类和 logger 按分层导入。domain/application 保持引擎无关。
- `src/game/logic/` 是保留的可调用示例库。命名游戏用 `npm run game:create -- --name <原名> --id <英文-kebab-case>` 创建 `src/game/<id>/`；游戏之间不互相依赖。公共抽象须有真实复用需求。
- 优先原生 Event、timer、Tween、Pool、Loader、Scene、SoundManager、LocalStorage 和 ui2，不建立同义转发层。`lx.res` 就是 `Laya.loader`。
- 固定 UI 来自 `.ls/.lh`，UI Prefab 和 Runtime 使用 `UI` 前缀；保留 `.meta` UUID。异步回写检查失效令牌。先停止副作用、销毁 owner，等待原始任务和组件销毁稳定后再 `Laya.Scene.gc()`；不操作私有引用计数。

需要判断影响范围时，运行 `npm run codex:plan -- <路径...>`。有 Git 的工程省略路径可读取工作区差异。`npm run --silent codex:check -- --json` 输出检查结果，`--engine` 追加计划内的真实引擎验收。结合实际消费者复核 deferred 与 manual。共享层、工具、测试和 Skills 不写入产品 ID、专属资源路径、业务规则或渠道凭据。参见[通用运行时与发布验收](LayaProject/docs/production-workflow.md)。

按改动选择必要验证：文档查差异和链接；TS 改动用 typecheck，行为改动跑相关测试；依赖边界改动加 check:architecture；资产或真实引擎行为用对应领域检查/Headless 探针。需要定位故障时可先做定向复现，不重复运行未受影响的检查。`verify` 用于跨模块回归，`verify:release` 用于正式发布，均非普通任务默认步骤。

Windows/macOS 共用，工具优先 Node 跨平台 API。环境见 `Books/LXFamework-Environment.md`。报告实际改动、验证和未验证项，不把单平台结果当作全平台证据。

图片默认采用 PNG 或 JPG/JPEG，保留项目选定的原始格式和 UUID。图片或图集改动用 `npm run audit:textures` 检查尺寸、显存估算、重复文件与导入配置。项目明确需要时才启用可选像素比对。UI 交互、布局及发布报告见[资源、界面与发布验收](LayaProject/docs/quality-gates.md)。`release:doctor` 区分自动验收、包体测量及设备待复核项。
