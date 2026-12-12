# 资源、界面与发布验收

所有命令在 `LayaProject/` 中运行。项目使用 Node 24 和锁文件中的开发依赖。基础检查只需项目已有依赖。默认采用 PNG 和 JPG/JPEG，保留原图格式、分辨率、画质和 UUID。

## Codex 如何选验证

先把拟修改的路径传给 `npm run codex:plan -- <路径...>`。变更完成后可运行 `npm run --silent codex:check -- --json --engine`。纹理、图集、导入策略和检查工具匹配 `laya-texture` 和 `audit:textures`。窗口、背景及预制体变更在成功构建后复用同一产物检查视口。热区或按压变更追加真实输入探针。没有本轮成功构建时后续探针标为跳过。按报告复核未分类文件和需要目标设备的事项。

静态窗口的显示节点、位置和父子结构由 IDE 序列化。`check:architecture` 使用 TypeScript AST 检查 UI 构造表达式，`validate:assets` 对挂载 UIViewLifecycle 的固定窗口 Runtime 加查构造、坐标赋值及显示树操作。诊断附行列。独立的动态表现脚本需要程序创建节点时，可在单个构造表达式前说明用途，例如 `const edge = /* @ui-dynamic decoration 按纹理纵横比生成补边 */ new Laya.GImage();`。类别为 `decoration`、`effect` 或 `list`。装饰和特效仅限图像及文字。列表优先使用 GList 模板。声明对固定窗口 Runtime 无效。语法检查不做跨文件数据流推断。

## 纹理诊断与交付核对

透明图片、UI、图集优先 PNG，无透明通道的大背景、照片可用 JPG/JPEG。Spine 页遵循原始导出规格。已有项目可以继续使用经过平台验证的 WebP。不同平台的纹理压缩和格式选择由具体项目负责。导入参数见[内容资产导入规格](asset-import.md)。

```sh
npm run validate:content-assets
npm run audit:textures
npm run --silent audit:textures -- --json
```

默认检查读取文件头、导入配置和 SHA-256，报告尺寸、重复资源、预计占用最高的五张源图。`estimatedRgbaBytes` 按每像素 4 字节累加，启用 mipmap 时计入完整的各级尺寸。总量按源图独立加载估算，实际显存还受平台压缩、图集合并、资源复用和加载范围影响。

只有资源区域、功能包、构建分包、格式、尺寸、导入配置相容且字节相同的资源才列为默认复用候选。检查不会修改资产或发布包。`savedBytes` 仅表示候选的预计文件节省量。需要独立副本时可指定 `--stage`，结果和 mapping.json 写入 local/texture-stages 下的独立目录。采用映射的项目自行接入加载路径。

### 可选的像素比对

仅在需要核对重新编码的纹理时安装开发工具。基础工程和运行时无需该库。

```sh
npm install --no-save sharp@0.34.5
npm run audit:textures -- --pixels --json
```

只有显式指定 `--pixels` 才解码单帧、正向、8 位图片，比对色彩配置和全分辨率 RGBA。解码器缺失或不支持输入时检查失败。`release:doctor` 也支持此参数。报告的 comparison 字段标识本次对照依据，默认 sha256，可选 rgba。

### 项目自定义映射

可用 `npm run audit:textures -- --aliases local/aliases.json --output local/delivery --json` 核对项目提供的映射及实际输出。清单使用相对于 assets 的路径。显式映射会取代自动候选，其余文件沿用原路径。

```json
{
  "aliases": [
    { "source": "bootstrap/images/a.png", "target": "bootstrap/images/b.png" }
  ]
}
```

禁止跨包、导入配置不兼容、重复源、链式映射和循环。默认模式阻断字节差异。像素模式会给出变化像素数量和最大通道差。若项目经人工比对确认接受有损替代，可在该条映射的 approval 中提供本次报告对应的 sourceHash（sha256）、targetHash、policyHash（policy）和非空 reason。图片或导入策略改变会使授权失效。该授权仅在像素模式生效，发布报告保留复核提醒。

## UI 组件与输入

通过 IDE 将脚本挂在对应节点上，也可从 `lx.ui.components` 获取构造器。组件配置在启用前设置。固定窗口仍沿用完整骨架和原生 Relation。

| 组件 | 使用方式 | 生命周期 |
| --- | --- | --- |
| UIHitArea | 在交互节点上设 minWidth、minHeight、left、right、top、bottom。scaleWithOwner 关闭时按舞台尺度计算最小尺寸。debug 显示边界 | 默认尊重已有自定义形状。按命中时的当前尺寸计算。停用时恢复原热区并取消始于扩展区域的待点击触摸 |
| UIBackgroundFitter | 挂在容器，image 指向直接子 GImage。cover、contain、fitWidth、fitHeight、focus、extend。焦点为 0 到 1 的图内坐标 | 监听宿主尺寸和图片加载。extend 以 contain 为基础调用 onExtend，项目绘制留白。动态更换 image、模式、焦点或直接更换纹理后调用 refresh |
| UITextEffects | 挂在 GTextField，设置上下渐变和两层描边。适合短单行标题。修改样式后调用 refresh | 监听文本和尺寸变化，同样式的整行复用纹理，最后一位使用者释放。单边上限 2048，活跃缓存上限 8 MiB。多行、富文本、空间或平台能力不足时保留原生文字。用 UITextEffects.snapshot() 查看统计 |

场景窗口的 UIViewLifecycle.maskContent 绑定内容面板，用面板局部坐标保护面板内部空白。默认遮罩覆盖宿主，maskScope 为 stage 时按舞台四角投影到当前宿主，仍受父级裁剪和层级约束。全局模态使用应用窗口。ownMaskVisual 让公共遮罩只负责输入，预制体绘制的背景应允许穿透。明确设置 passThroughMask 的非模态附属层才允许下层响应遮罩。应用 UIRoute 支持同名选项及 maskContent(window) 回调。遮罩范围和点击关闭互相独立。框架不根据节点名称、颜色或透明度替项目推断语义。

## UI 验收与发布报告

- `npm run audit:ui` 在原地构建一次，执行窗口、输入、生命周期和三个附加视口的浏览器探针。
- `audit:interaction`、`audit:responsive`、`audit:lifecycle` 可分别运行。已有本轮 Web 包时加 `-- --reuse`。仅在输入和构建配置未变时复用。
- 扫描范围是启动后可见的 GButton 和 GTextField。检测小热区、同级包围盒重叠、遮挡、扩展边缘被裁切、越界及文字溢出。旋转、滚动裁剪、合法叠放可能产生提示。可在 settings/HeadlessValidation.json 的 uiAudit 设置 minimumTarget（默认 32 舞台单位）和 failOnWarnings（默认 false）。项目自有路由仍需探针主动打开并检查。
- `npm run release:doctor` 运行发布级工程、全量测试、原生资产解析、Web 构建及浏览器检查。已生成相同输入的 Web 构建时可加 `-- --reuse`。报告在 `local/release-doctor/report.json` 和 `report.md`。加 `--json` 方便 CI 读取。异常退出码非零，`review-required` 保留待人工核对项。
- 微信与抖音分别用 `build:wechat`、`build:douyin` 生成当前产物，再运行 `npm run release:doctor -- --platform wxgame --platform bytedancegame`。工具核对入口、结构、体积和与源图同路径的包内纹理。未匹配的裁剪、重命名或远端纹理须单独复核。可传入 `--aliases` 及 `--texture-output` 核对映射交付。
- 使用 `--budgets local/budgets.json` 时，JSON 顶层按平台名分组，字段为 strict、main-limit-bytes、subpackage-limit-bytes、total-limit-bytes、reserve-bytes。strict 为 true 时通过环境变量 LX_WXGAME_APP_ID 或 LX_BYTEDANCEGAME_APP_ID 提供预期 AppID，并声明主包和总量上限。有本地分包时同时指定分包上限。各平台使用当前项目核准的配额。缺少预算或设备实测时报告保留提醒。
