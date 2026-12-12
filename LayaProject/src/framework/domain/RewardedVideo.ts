/** 宿主只报告播放结果。发奖、账号校验和去重归调用方。 */
export type VideoPlaybackResult = "completed" | "skipped" | "unavailable" | "failed";

export interface RewardedVideoDriver {
    readonly kind: "live" | "simulation";
    /** 返回解绑宿主回调的同步清理函数。允许同步完成或重复回调。 */
    open(placement: string, finish: (result: VideoPlaybackResult) => void): () => void;
}

export type RewardedVideoResult = VideoPlaybackResult | "unsupported" | "busy" | "cancelled" | "timeout";
