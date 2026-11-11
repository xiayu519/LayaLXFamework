---
name: framework-sync
description: 显式同步 LayaLXFamework 版本，或排查 manifest、lock、来源及同步冲突时使用；日常框架或游戏开发不触发。
---

# Framework Sync

- 命令与范围见 [同步说明](../../../LayaProject/docs/framework-distribution.md)。manifest/lock 只记录同步范围和来源，不限制当前项目开发。
- 同步前核对目标 ref 和重叠的本地改动，包括已提交的修改；保留或合并差异，只有明确替换时使用 `--overwrite-local`。
- 同步后按差异验证实际消费者；来源诊断只在同步或排查来源问题时执行，不附带模型、记忆或无关游戏验证。
