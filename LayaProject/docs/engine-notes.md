# 固定版本的开发注意事项

仅在涉及对应问题时查阅。实现和行为测试是当前依据。

- LayaAir 3.4.1 的 JSON、二进制加载结果通常是 `TextResource`，实际数据在公开的 `data` 字段。Luban 入口同时兼容裸 ArrayBuffer/视图；测试不能只模拟裸 JSON 对象。
- 原生层级加载可能在依赖返回 null 时仍创建父 Prefab。框架在启动前注册限定 3.4.1 的兼容实现，失败依赖阻止父资源成功，沿用原生缓存、下载重试和进度。
- GLoader 换图和 Web 渲染单元池的 3.4.1 兼容处理见 [资源生命周期](ui-resource-lifecycle.md)，升级引擎时复查对应源码。
- 渲染 CT 计数按统计窗口发布，启动立即读取的零值不能用于性能验收。GPU driver 统计与 Resource 账面值不同；CPU 账面值不是 JS heap/进程内存，平均 DrawCall 也不是峰值。
- 禁用默认 UI skin 收集还需检查 horizontalScrollBar、verticalScrollBar、popupMenu、tooltipsWidget 的默认引用；具体配置见 [PlayerSettings](../settings/PlayerSettings.json)。
- Headless 探针等待明确后置条件并设置超时，不依靠固定短延时。CDP 使用显式 `ws` 依赖，避免依赖宿主全局 WebSocket。
- Luban 文本生成物按 LF 归一化比较，二进制表仍逐字节比较；保留 `.meta` UUID。
- 存档损坏/迁移失败返回恢复原因并保留原文，未来版本拒绝覆盖；仅不存在的 key 自动保存默认值。HTTP 超时/退避受宿主 `2_147_483_647ms` 上限约束。
