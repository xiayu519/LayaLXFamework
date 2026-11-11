/** 通过真实 HTTP 和 Laya 加载器验证失败传播、共享资源隔离及恢复。 */
export default function hierarchyDependenciesProbe() {
    return `(async () => {
        const suffix = Date.now().toString(36);
        const url = '/__lx_resource_hierarchy.lh?case=' + suffix;
        const healthyUrl = '/__lx_resource_prefab.lh?case=healthy-' + suffix;
        const options = { type: Laya.Loader.HIERARCHY, noRetry: true, silent: true };
        let node;
        let pooled;
        const poolId = 'dependency-validation-' + suffix;
        const clearFailedFixture = (parent, id, failures) => {
            const urls = [parent, ...['middle', 'leaf'].map(level => '/__lx_resource_hierarchy.lh?case='
                + id + '&level=' + level + '&failures=' + failures)];
            for (const failedUrl of urls) {
                if (Laya.loader.getRes(failedUrl) != null) throw new Error('Expected only failed fixture resources.');
                Laya.loader.clearRes(failedUrl);
            }
        };
        try {
            const [failed, healthy] = await Promise.all([
                Laya.loader.load(url, options), Laya.loader.load(healthyUrl, options)
            ]);
            if (failed !== null || Laya.loader.getRes(url)) throw new Error('Incomplete parent was accepted or cached.');
            if (!(healthy instanceof Laya.Prefab)) throw new Error('Independent healthy load was affected.');
            // 原生 Loader 缓存 null；只清理本次失败链的地址，再显式重试。
            clearFailedFixture(url, suffix, 1);
            const recovered = await Laya.loader.load(url, options);
            if (!(recovered instanceof Laya.Prefab)) throw new Error('Parent could not recover after dependency success.');
            node = recovered.create();
            if (node.getChildAt(0)?.getChildAt(0)?.name !== 'RecoveredLeaf') throw new Error('Recovered nested prefab is incomplete.');

            const poolUrl = '/__lx_resource_hierarchy.lh?case=pool-' + suffix + '&failures=' + (Laya.loader.retryNum + 1);
            lx.pool.register({ id: poolId, url: poolUrl, maxIdle: 0 });
            let rejected = false;
            try { pooled = await lx.pool.acquire(poolId); } catch { rejected = true; }
            if (!rejected) throw new Error('Pool accepted an incomplete prefab.');
            clearFailedFixture(poolUrl, 'pool-' + suffix, Laya.loader.retryNum + 1);
            pooled = await lx.pool.acquire(poolId);
            if (pooled.getChildAt(0)?.getChildAt(0)?.name !== 'RecoveredLeaf') throw new Error('Pool recovered an incomplete node.');
            lx.pool.release(poolId, pooled);
            pooled = undefined;
            lx.pool.drain(poolId);
            if (Laya.loader.getRes(healthyUrl) !== healthy || healthy.destroyed) throw new Error('Recovery disturbed a healthy resource.');
            return { passed: true, failedParentRejected: true, nestedRecovery: true, independentLoad: true, poolRecovery: true };
        } finally {
            node?.destroy();
            if (pooled) lx.pool.release(poolId, pooled);
            await new Promise(resolve => Laya.timer.frameOnce(1, null, resolve));
            Laya.Scene.gc();
        }
    })()`;
}
