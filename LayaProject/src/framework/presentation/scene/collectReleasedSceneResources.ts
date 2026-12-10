/** 在 owner 销毁且渲染提交稳定后，释放场景资源和已归还的 2D 渲染目标。 */
export function collectReleasedSceneResources(): void {
    Laya.Scene.gc();
    const pool = Laya.RenderTexture2D;
    if (Laya.LayaEnv?.version !== "3.4.1" || !pool?.cleanupExpired) {
        return;
    }
    // 3.4.1 的 clearPool 在低于 256 MiB 时直接返回。过期回收仅处理池中的目标。
    const timeout = pool.cleanupTimeout;
    const interval = pool.cleanupFrameInterval;
    try {
        pool.cleanupTimeout = 0;
        pool.cleanupFrameInterval = 0;
        pool.cleanupExpired();
    } finally {
        pool.cleanupTimeout = timeout;
        pool.cleanupFrameInterval = interval;
    }
}
