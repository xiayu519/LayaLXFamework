# 可选的框架同步

所有项目都可直接修改 framework、工具、配置与工作流，不因上游/下游身份增加审批或开发门禁。`framework.manifest.json` 仅定义同步范围；`.framework-lock.json` 仅记录来源基线，不是文件写入锁。默认 verify 和发布验收不运行来源检查。

## 使用

在 `LayaProject/` 中显式执行：

```shell
npm run framework:sync -- --ref v0.2.0
# 或跟随一个已提交的分支快照
npm run framework:sync -- --channel main
```

`--repository <url>` 指定来源；`--source <本地仓库>` 用于本地联调。Tag 或 channel 最终解析为固定 commit，保证同步来源可追溯。源仓库需要有对应提交；普通开发无需建立这些来源。

同步前工具比较本地内容和旧基线，发生覆盖冲突时停止，保留本地改动；确认替换具体差异时才使用 `--overwrite-local`。这一保护仅作用于同步覆盖。无需为日常修改切换仓库或分支，也无需改写 lock。

`check:framework-integrity` 和 `check:framework-upstream` 是显式同步诊断工具，分别检查同步配置/本地差异及来源真实性。手动 GitHub Workflow 可验证同步工具，不自动在 push/PR 执行。仓库不指定 CODEOWNERS 或分支审批策略。

## 同步范围

框架源码、工具、行为测试、文档和根 Codex 规则由 manifest 列出。游戏代码、启动资源、功能资源和 Design/Tables 由当前项目维护，不随框架覆盖。共享 JSON 字段只在使用同步工具时按 manifest 合并；修改这些字段前需考虑真实引擎和代码依赖，而非上游身份。

旧 lock 中已退出管理的游戏资产和 CODEOWNERS 保留，避免同步删除项目内容；其余退役文件按原同步差异规则处理。依赖发生变化时更新 package-lock，并按实际代码影响验证。

## 游戏启动

`AppEntry.main()` 显示 Startup，然后调用 `lx.init(GameApplication)`；根数据同步后进入 initialWorld，销毁 Startup 展示。`src/game/bootstrap/GameStartup.ts` 选择配置和 StartupScene，框架模块在 lx.ts 组装。

模板位于 `src/game/logic/`，使用开发模拟器。新游戏实现自己的 register/initialize/synchronization/dispose，接入真实协议；UI 和 Scene 的 owner 随业务寿命清理。`tipPrefabUrl` 和 Loading 展示由游戏配置提供。
