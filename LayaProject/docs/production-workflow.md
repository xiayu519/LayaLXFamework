# 通用运行时与发布验收

本文是共享框架的使用说明。各工程自行持有产品配置、渠道凭据、分包路径、奖励规则和美术资产。命令在 `LayaProject/` 执行。

## Codex 从哪里开始

修改前可把目标文件传给 `npm run codex:plan -- <路径...>`，查看相关技能和验证项。实现后用 `npm run codex:check` 运行当前差异对应的静态检查与测试。涉及引擎时用 `--engine` 或针对现有构建执行专项探针。更多选项见[工作流](../../Books/LXFamework-Codex-Workflow.md)。

项目在 `settings/HeadlessValidation.json` 中设置 `uiProbe.sceneId`、`baseRouteId`、`loadingRouteId`、`prefabUrl` 和 `args`。sceneId 指向当前场景，baseRouteId 指向其中可见的宿主页，loadingRouteId 指向应用级 Loading 路由。旧配置未指定 sceneId 时按可见路由匹配唯一场景。跨场景复用同一路由时应显式配置。框架验收夹具使用标准全屏槽位。

## 窗口与异步操作

场景窗口在 `.lh` 的 `UIViewLifecycle` 设置默认策略。全屏布局默认 `top-only`，可选 `inset`。[布局文档](ui-layout.md)说明背景、内容和子宿主的坐标系。应用级 GWindow 保留原路由策略。

```ts
// 在场景 Runtime 的 onBind 中，session 由本次展示提供。
session.listen(this.confirmButton, Laya.Event.CLICK, () => this.confirm());
const updated = await session.applyAsync(this.readTitle(), title => {
    this.title.text = title;
});
// 需要打开子窗口时可单独设置本次策略。
if (updated && session.token.isCurrent()) {
    await session.show(detailsRoute, args, { modal: true, closeOnMaskClick: false });
}
```

- 单次遮罩配置随展示结束。同一预制体下次打开恢复静态配置。上方存在非模态窗口时，点击不会跨过该窗口关闭下层。
- `listen` 返回可重复调用的解除函数。提前解绑会从本次展示的清理队列移除。多次注册同一函数产生独立订阅。模型快照和合并刷新仍使用 `bindData`。
- `applyAsync` 追踪底层 Promise，当前展示有效时同步执行 render 并返回 true。迟到成功返回 false，失败仍抛出。传入函数只做同步更新。跨多个 await 的任务可用 `session.track`、`session.token.signal` 和 `session.token.commit`。
- 异步操作产生的持久结果由独立模型保存。即使界面关闭，业务也应完成该操作的对账。展示失效只影响 UI 回写。

## 启动、内存与慢帧

`lx.diagnostics.snapshot()` 在初始化失败时也可读取。每轮初始化独立记录最多 64 条，包含模块耗时、启动与关闭阶段、异常类型和内存回收请求。不会自动发送。自定义平台 name 和异常类型使用稳定代号，避免动态用户信息。完整异常仍沿原 Promise 传递。

`ready` 表示框架模块和首次同步完成。`started` 表示已完成初始 World 进入，未配置 World 时在 READY 监听结束后记录。首屏可操作的时点应由产品 UI 单独观测。原生加载页打开早于 lx.init，未计入这些耗时。

```ts
const sample = lx.performance.sampleFrames({
    warmupFrames: 30, capacity: 600, thresholdMs: 50, signal: session.token.signal
});
// 在负载稳定后读取。完整窗口可用 frames === 600 判断。
const frames = sample.snapshot();
const counters = lx.performance.capture();
sample.stop();
```

`sampleFrames` 按需挂接原生 frameLoop。进入后台与恢复后的首帧排除在统计之外。无样本返回 undefined，满窗后覆盖最早帧。p50/p95/p99 按最近秩取值，slowFrames 严格大于 thresholdMs。取消、手动停止或根停机均会解绑。帧间隔包含主线程等待，不能直接推算 GPU 耗时。真实验收记录设备、场景、构建版本、预热与样本数。

平台内存告警或明确的内容切换边界可在 `lx.ready` 时调用 `lx.trimMemory()`。该调用尝试释放各场景已隐藏且不在展示中的缓存和所有空闲 Prefab 实例。活跃对象、加载中的共享资源继续由原持有者管理。失败聚合抛出，调用者应处理。重资源销毁与原生 GC 仍按[资源生命周期](ui-resource-lifecycle.md)安排。

## 激励视频适配

由宿主适配器实现 `PlatformService.rewardedVideo`，通过 `ApplicationConfig.platform` 注入。实现签名见 [RewardedVideoDriver](../src/framework/domain/RewardedVideo.ts)。驱动的 open 必须同步返回监听释放函数。宿主明确确认完整播放时才能调用 finish("completed")。未完整观看返回 skipped，暂无可播放内容返回 unavailable，异常返回 failed。

```ts
const outcome = await lx.rewardedVideo.show(placement, session.token.signal);
```

缺少驱动返回 unsupported，重复调用返回 busy，取消或停机返回 cancelled。默认等待 120 秒，可通过 `rewardedVideoTimeoutMs` 配置。超时返回 timeout。除 completed 外的任何状态均不得按播放完成处理。框架不发奖。需要离开窗口后继续对账的操作由账号层持有信号。模拟驱动仅限引擎预览。本框架不包含具体厂商的广告位和 SDK 凭据。

## 小游戏包体

```sh
npm run build:wechat
npm run build:douyin
npm run --silent analyze:packages -- --build-root release/wxgame --json
```

两条构建命令调用引擎原生目标，并统计本地 RAW 字节。默认不填 AppID，不写渠道额度。已有产物可传以下检查选项。

| 选项 | 含义 |
| --- | --- |
| `--main-limit-bytes` | 主包上限 |
| `--subpackage-limit-bytes` | 每个本地分包上限 |
| `--total-limit-bytes` | 主包与本地分包合计上限 |
| `--reserve-bytes` | 总量额外预留，要求同时传总量上限 |
| `--remote-root` | 远程资源输出根，远程字节单列 |
| `--app-id` | 核对产物中的目标 AppID，禁止写入或替换 |
| `--strict` | 要求主包、总量上限与预期 AppID，核查入口文件和配置 |
| `--json` | 仅用于 analyze:packages，适合机器读取 |

`outcome` 为 measured-only 时没有预算结论。passed 只覆盖传入的预算，failed 退出码为 1，输入或目录错误退出码为 2。每包报告最多五个最大文件。分包以产物 game.json 核对 BuildSettings，重复和嵌套根会报错。上传前还需核对目标平台当期规则、开发者工具编译大小、宿主冷启动、弱网失败、前后台恢复及真机内存趋势。Web 的 `verify:release` 不代替这些验证。

## 深入验收

PNG/JPG 资源诊断、纹理映射、热区、弹窗内容边界、背景适配、文字特效、AST 检查和双端发布报告见[资源、界面与发布验收](quality-gates.md)。
