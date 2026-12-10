import type { AppService } from "../../application/lifecycle/AppService";

/** 3.4.1 微信长音频在 canplay 内 seek。同步触发 canplay 的宿主可能重入同一回调。 */
export class WechatAudioCompatibility implements AppService {
    public readonly name = "wechat-audio-compatibility";
    private restore?: () => void;

    public start(): void {
        if (this.restore || Laya.LayaEnv?.version !== "3.4.1") return;
        const native = Laya.MgInnerAudioChannel;
        const media = Laya.PAL?.media;
        if (!native || media?.longAudioClass !== native) return;

        class StableWechatChannel extends native {
            protected override createContext() {
                const context = super.createContext();
                type Listener = () => void;
                const onCanplay = context.onCanplay.bind(context);
                const offCanplay = context.offCanplay.bind(context);
                const listeners = new WeakMap<Listener, Listener>();
                context.onCanplay = (listener: Listener) => {
                    let wrapped = listeners.get(listener);
                    if (!wrapped) {
                        let notifying = false;
                        wrapped = () => {
                            if (notifying || listeners.get(listener) !== wrapped) return;
                            notifying = true;
                            try { listener(); }
                            finally { notifying = false; }
                        };
                        listeners.set(listener, wrapped);
                    }
                    onCanplay(wrapped);
                };
                context.offCanplay = (listener: Listener) => {
                    const wrapped = listeners.get(listener);
                    if (!wrapped) return;
                    listeners.delete(listener);
                    offCanplay(wrapped);
                };
                return context;
            }
        }

        media.longAudioClass = StableWechatChannel;
        this.restore = () => {
            if (media.longAudioClass === StableWechatChannel) media.longAudioClass = native;
        };
    }

    public stop(): void {
        this.restore?.();
        this.restore = undefined;
    }
}
