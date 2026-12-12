# UI 屏幕与安全区适配

当前模板项目默认使用 `720×1280`。框架不规定下游项目设计分辨率；每个项目在自己的 `settings/PlayerSettings.json` 中维护 `resolution.designWidth`、`resolution.designHeight` 和方向，`720×1280`、`750×1334` 或其他尺寸都可以作为该项目的设计画布。竖屏商业小游戏默认使用 LayaAir 推荐的 `fixedwidth`：项目设计宽度用于等比缩放，运行时 Stage 高度由当前窗口比例决定。若某个项目明确需要不同的可视区域策略，再由该项目调整 `scaleMode`，不写入框架公共契约。

所有屏幕 UI 的最终布局边界取 Laya 适配完成后的 Stage 逻辑尺寸。场景 uiRoot 与原生 GRoot 使用同一屏幕坐标，布局服务同时支持普通 GWidget 和 GWindow；不以某个 Prefab 设计尺寸或设备物理像素作为最终边界。平台安全区和微信胶囊坐标也换算到这套运行时逻辑坐标。

## 常驻根与平台边界

`GRoot.inst` 承载应用 lx.ui 的原生 GWindow，由 ui2 管理 modal 和显示顺序。场景的页面、HUD 和弹窗都挂在 `.ls` 声明的 uiRoot，和 Area2D 并列；不为每个场景创建 GRoot，也不改引擎默认 Root。`UILayoutService` 随 runtime 启停，监听 Stage resize，并从 `PlatformService.viewport` 读取平台窗口、安全区和顶部宿主占用区域；安全区只在界面骨架内应用一次，uiRoot 不重复扣除。

平台工厂依据引擎标识和宿主能力选择 Web、微信或其他已支持的小游戏。平台适配器提供可用的安全区及右上角占用区域。布局服务转换到 Stage 逻辑坐标，`snapshotForHost` 再裁剪到宿主局部坐标。局部宿主与胶囊横向无交集时保留自己的安全区。胶囊横移也会触发布局订阅。

## 所有窗口的 `.lh` 约定

全部窗口在 `.lh` 中固定声明以下完整层级及顺序，未使用的节点留空保留。全屏按适配需求填充 full 或 mid；弹窗全部面板内容放入 mid：

```text
Root
├─ full
└─ safeContent
   ├─ top
   ├─ full（保持源资产坐标的全屏内容区）
   ├─ mid
   └─ bottom
```

- `Root/full`：铺满当前屏幕，适合背景、自定义遮罩和边缘特效。
- `safeContent`：默认铺满运行时舞台，作为 `top/full/mid/bottom` 的结构容器；自身不应用安全区位移。
- `top`：保持自身设计高度、横向铺满，并移动到刘海和微信胶囊下方。
- `safeContent/full`：保持 `.lh` 中声明的位置、尺寸和缩放；需要随舞台尺寸变化时由源资产 Relation 明确声明。
- `mid`：fullscreen 下保持 `.lh` 中声明的位置、尺寸和缩放；center-popup 下在 `topSafeArea` 内等比适配和居中。
- `bottom`：保持 `.lh` 中声明的位置、尺寸和缩放；需要贴舞台底部时由源资产 Relation 明确声明。

空 top/bottom 的设计高度固定为 0；其他空槽位仍保留，空容器使用 mouseThrough 避免拦截输入。默认只有 top 自动读取安全区；center-popup 的 mid 参与布局与开合动画。槽位内部的按钮、文本和列表使用 ui2 Relation 表达自身的响应式需求。

两个 full 是固定的不同槽位，不能同时导出为同一 Runtime 的同名字段；需要脚本引用时用 `backgroundFull/contentFull` 原生属性引用，或者由独立 Runtime 管理各自作用域。

所有挂载 `UIViewLifecycle` 的 `.lh` 都由 `validate:assets` 检查上述完整顺序。对应 Runtime 不得运行时创建固定显示节点、直接写静态节点 `x/y` 或调用 `pos()`；固定结构和位置必须回到源资产。动态列表使用 GList 模板，动画使用 Tween，特效使用独立 Prefab，不把动态内容误写成固定窗口骨架。

场景全屏页可在 `UIViewLifecycle.safeContentMode` 选择 `inset`。此时 Root/full 仍铺满宿主，safeContent 取 topSafeArea，top 使用局部原点，内部标题、列表和底栏随 Relation 适配。无需再次减去顶部高度。弹窗继续使用居中策略。

默认 `top-only` 允许背景延伸到异形屏边缘，胶囊只改变 `top` 的起点，`full`、`mid` 和 `bottom` 不因平台安全区重排。需要整体限制在安全区的独立窗口使用 `safe-screen`；需要安全区内居中的弹窗使用 `center-popup`。

`.lh` 必须拥有一个用于编辑器排版的设计宽高，但这个数值只属于该资源的创作画布。`fullscreen` 按运行时 Stage 调整原生页面、窗口 Pane、Root/full、safeContent 和 top；`safe-screen` 调整整个 Pane。内置界面的创作尺寸不限制下游设计分辨率。

## owner、host、layout

owner 决定谁关闭和回收 UI，host 决定实际父节点，layout 决定骨架适配。全屏或弹窗不决定 owner；场景可以拥有独立弹窗，当前页面也可以拥有子弹窗。

| 打开入口 | owner | host / 原生对象 |
| --- | --- | --- |
| `lx.ui.show()` | 应用 | 原生 GRoot / GWindow |
| `scene.ui.show()`、`session.ui.show()` | 场景 | 场景 uiRoot / GWidget Runtime |
| `session.show()` | 当前 UI 展示 | 继承所在场景 uiRoot / GWidget Runtime |

父展示关闭时，`session.show()` 打开的子 UI 连同隐藏缓存和待加载请求一起销毁；`session.ui.show()` 打开的独立窗口仍归场景。场景离场清理全部所属 UI。singleton 按 owner 隔离，retention:hide 只在 owner 存活期间复用；multiple 只允许 destroy。

## Prefab 配置与轻量注册

界面逻辑放在 .lh 根节点静态 Runtime 脚本中。根节点必须静态挂载并启用 UIViewLifecycle；在 IDE 的该组件属性面板选择固定参数，注册代码不再重复这些参数。

| UIViewLifecycle 属性 | 用途 |
| --- | --- |
| layout | fullscreen 或 center-popup；不按 layer 猜测 |
| layer | Background / Screen / HUD / Popup / Guide / Toast / System |
| openMode | replace 关闭下层全屏；stack 叠加下层。弹窗强制 stack |
| modal | 是否请求所属宿主的公共遮罩 |
| closeOnMaskClick | 有遮罩时能否点击空白关闭 |
| multiplicity | singleton 按 owner 隔离；multiple 允许多实例 |
| retention | destroy 关闭销毁；hide 在 owner 存活期间缓存。multiple 只能 destroy |

Fullscreen 模板默认 Screen/replace、非模态、singleton/destroy；Popup 模板默认 Popup/stack、modal:true、closeOnMaskClick:true、singleton/destroy。确认框示例使用 multiple/destroy，旅行背包使用 singleton/hide。配置在原生反序列化后校验，漏挂、禁用或非法组合会报错。层级范围、真实关闭与返回流程见 [UI 层级与打开方式](ui-navigation.md)。

```ts
const battleHudRoute: UIViewRoute<BattleHudArgs> = {
    id: "battle-hud",
    url: "game/ui/BattleHud.lh",
    // 默认调用 .lh 中已静态配置的 Runtime.onBind(args, session)。
};

const resultRoute: UIViewRoute<ResultArgs, ResultView> = {
    id: "battle-result",
    url: "game/ui/BattleResult.lh",
    // ResultView 只需 import type；额外依赖由组合根注入。
    bind: (view, args, session) => view.onBind(args, session, rewards),
    onClosed(_view, args) {
        // 只处理关闭后的业务；节点可能已经销毁。
    },
};
```

fullscreen 铺满屏幕，只让 top 适配平台顶部安全区，其余槽位保持源资产布局。center-popup 的根与 safeContent 铺满舞台，mid 保留设计尺寸并在 `topSafeArea` 内居中；空间不足等比缩小，只对 mid 播放开合动画。模态和布局分别配置；打开方式只影响全屏，弹窗保持叠加且仍归原场景或父展示。

应用级 GWindow 继续由 UIRoute/register 配置和创建，用于 Loading 等跨场景窗口；其 safe-screen 将整个 Pane 限制在安全区。它与场景原生 GWidget 的 UIViewRoute 是两个明确用途，不能把应用创建器复制到普通场景 UI。

特殊界面可以读取 `lx.ui.layout.snapshot()` 获得 `viewport`、`safeArea` 和 `topSafeArea`；一般业务只需遵循槽位约定。布局和动画不改变宿主，Root/full/safeContent 与宿主遮罩不参与 mid 缩放。关闭、销毁、重复打开和 resize 需要取消或更新旧 Tween，阻止旧回调修改新展示。应用 GWindow 使用原生动画扩展点；场景 UIViewRoute 由 SceneUI 管理原生 GWidget 的展示。

上例 HUD 与结算弹窗都经 `registerView()` 注册，场景使用 `this.ui.show(route, args)` 打开。属于某个页面的确认框使用 `session.show(resultRoute, args)`；独立结算窗口使用 `session.ui.show(resultRoute, args)`。应用级 GWindow 使用 `register()` 与 `lx.ui.show()`。

公共 `Tip` 使用 `topSafeArea` 定位；当安全区比 Tip 设计尺寸更窄时会整体等比缩小，并按缩放后的显示宽度居中，回池时恢复原始变换。

## 通用 Mask 与关闭后处理

Popup 骨架在 UIViewLifecycle 中预置 modal:true、closeOnMaskClick:true；仅修改 layout 不会隐式覆盖其他属性。场景使用宿主 uiRoot 内的局部 Sprite 遮罩，应用复用原生 GRoot.modalLayer；都紧邻最高可见模态窗口下方：全屏、A、Mask、B，关闭 B 后恢复为全屏、Mask、A。场景 Sprite 只承担遮罩绘制和输入拦截，跟随宿主 resize，不需要 Runtime 控件引用。点击只关闭最上层可交互模态窗口，不能越过上方非模态窗口关闭下层；场景 Mask 不迁移到全局 GRoot。

closeOnMaskClick:false 保留遮挡但不允许点空白关闭。modal:false 不为本窗口请求遮罩，可在 full 内放自定义全屏按钮，通过 session.close() 关闭；应用窗口才使用 lx.ui.close，仍保留下层模态窗口的遮罩。Root 和 safeContent 的透明区域透传到 Mask，mid 吸收内部空白点击；full 内自定义按钮需要覆盖整个 full 并设置原生 Size Relation。

场景 route 使用 `onClosed(view, args)`，应用 BaseGameWindow 覆写 protected `onClosed(): void`。每次实际展示关闭后调用一次，hide 缓存重开可再次调用，未展示的取消不调用。先结束展示订阅和旧异步；钩子只做业务后处理，节点可能已销毁，不替代框架清理。模型订阅及奖励晚到处理见 [数据绑定](ui-data-binding.md)。

## 当前公共界面

`UISceneLoading.lh` 和 `UILobby.lh` 使用完整骨架，内容填入 mid，top/full/bottom 留空；背景覆盖屏幕，fullscreen 内容保持源坐标。Loading 使用 GRoot，UILobby 是场景内原生页面。UIFullscreen/UIPopup 模板、UIInventory、UIFullscreenMid、UIBattle 和 UIConfirmation 同样保留全部节点。按钮、列表项、UIPanelChrome 和池化 UITip 是组合组件，按各自职责嵌入或由对应服务呈现。

[旅行背包示例](ui-examples.md) 保留 `safeContent(top / full / mid / bottom)`，mid 留空：顶部标题和汇总、源资产确定范围的虚拟列表、底部选择信息和操作按钮。Headless 探针检查模拟安全区只改变 top，其他槽位不发生安全区重排。
