import { MiniGamePlatformService } from "./MiniGamePlatformService";

export class WeChatMiniGamePlatformService extends MiniGamePlatformService {
    public constructor() {
        super("wx", "platform:wechat-mini-game");
    }

    public static isSupported(): boolean {
        return MiniGamePlatformService.supports("wx");
    }

    public override openExternalUrl(_url: string): void {
        throw new Error("Opening arbitrary external URLs is unsupported in WeChat Mini Game.");
    }
}
