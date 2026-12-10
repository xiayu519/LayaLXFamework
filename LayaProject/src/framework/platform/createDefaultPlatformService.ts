import type { PlatformService } from "./PlatformService";
import { WebPlatformService } from "./WebPlatformService";
import { WeChatMiniGamePlatformService } from "./WeChatMiniGamePlatformService";
import { MiniGamePlatformService, type MiniGameHost } from "./MiniGamePlatformService";

export function createDefaultPlatformService(): PlatformService {
    const browser = Laya.Browser;
    if (Laya.LayaEnv?.isConch || browser?.onLayaRuntime) {
        throw new Error("Native platform requires ApplicationConfig.platform.");
    }
    if (Laya.LayaEnv?.isEditor) {
        return new WebPlatformService();
    }
    // 部分引擎适配器也提供 wx 别名，先用实际宿主标记选择 SDK；编辑器小游戏预览如已注入宿主 API 同样优先识别。
    const hosts: readonly [boolean | undefined, MiniGameHost, string][] = [
        [browser?.onTTMiniGame, "tt", "douyin"], [browser?.onQQMiniGame, "qq", "qq"],
        [browser?.onBDMiniGame, "swan", "baidu"], [browser?.onAlipayMiniGame, "my", "alipay"],
    ];
    const selected = hosts.find(([flag]) => flag);
    if (selected) {
        const [, host, name] = selected;
        if (!MiniGamePlatformService.supports(host)) {
            if (Laya.LayaEnv?.isPreview) {
                return new WebPlatformService();
            }
            throw new Error(name + " API is unavailable; provide ApplicationConfig.platform.");
        }
        return new MiniGamePlatformService(host, "platform:" + name + "-mini-game");
    }
    if (WeChatMiniGamePlatformService.isSupported()
        && (!browser?.onMiniGame || browser.onWXMiniGame)) {
        return new WeChatMiniGamePlatformService();
    }
    if (browser?.onMiniGame || browser?.onWXMiniGame) {
        if (Laya.LayaEnv?.isPreview) {
            return new WebPlatformService();
        }
        throw new Error("Unsupported mini-game platform; provide ApplicationConfig.platform.");
    }
    return new WebPlatformService();
}
