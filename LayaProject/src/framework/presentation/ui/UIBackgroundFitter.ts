const { regClass, property } = Laya;
export type BackgroundFit = "cover" | "contain" | "fitWidth" | "fitHeight" | "focus" | "extend";

export interface BackgroundRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** 宿主为设计好的容器，图片为直接子节点。extend 把留白信息交给项目绘制。 */
@regClass()
export class UIBackgroundFitter extends Laya.Script {
    @property({ type: Laya.GImage, caption: "背景图" }) public image?: Laya.GImage;
    @property({ type: String, caption: "适配方式", enumSource: [
        { name: "铺满", value: "cover" }, { name: "完整显示", value: "contain" },
        { name: "按宽", value: "fitWidth" }, { name: "按高", value: "fitHeight" },
        { name: "视觉焦点", value: "focus" }, { name: "扩展留白", value: "extend" }
    ] }) public mode: BackgroundFit = "cover";
    @property({ type: Number, caption: "焦点 X (0–1)" }) public focusX = 0.5;
    @property({ type: Number, caption: "焦点 Y (0–1)" }) public focusY = 0.5;
    public onExtend?: (rect: BackgroundRect, host: Laya.Sprite) => void;
    private previous = "";
    private watched?: Laya.GImage;

    public static fit(mode: BackgroundFit, w: number, h: number, iw: number, ih: number, fx = 0.5, fy = 0.5): BackgroundRect {
        if (![w, h, iw, ih].every(n => Number.isFinite(n) && n > 0)) throw new RangeError("Invalid background dimensions");
        const sx = w / iw, sy = h / ih;
        const scale = mode === "fitWidth" ? sx : mode === "fitHeight" ? sy
            : mode === "contain" || mode === "extend" ? Math.min(sx, sy) : Math.max(sx, sy);
        const width = iw * scale, height = ih * scale;
        const position = (space: number, size: number, focus: number): number => mode === "focus"
            ? Math.max(space - size, Math.min(0, space * 0.5 - size * focus)) : (space - size) * 0.5;
        return { width, height, x: position(w, width, fx), y: position(h, height, fy) };
    }

    public override onEnable(): void {
        this.owner.on(Laya.Event.RESIZE, this, this.refresh);
        this.refresh();
    }

    public override onDisable(): void {
        this.owner.off(Laya.Event.RESIZE, this, this.refresh);
        this.watched?.off(Laya.Event.LOADED, this, this.refresh);
        this.watched = undefined;
        this.previous = "";
    }

    public override onDestroy(): void { this.onExtend = undefined; }

    public refresh(): void {
        const host = this.owner as Laya.Sprite;
        const image = this.image;
        if (image !== this.watched) {
            this.watched?.off(Laya.Event.LOADED, this, this.refresh);
            this.watched = image;
            image?.on(Laya.Event.LOADED, this, this.refresh);
            this.previous = "";
        }
        if (!image || image.destroyed || image.parent !== host || !image.texture) return;
        const iw = image.texture.sourceWidth, ih = image.texture.sourceHeight;
        if (!iw || !ih || !host.width || !host.height) return;
        const key = [host.width, host.height, iw, ih, this.mode, this.focusX, this.focusY].join(",");
        if (this.previous === key) return;
        this.previous = key;
        const rect = UIBackgroundFitter.fit(this.mode, host.width, host.height, iw, ih, this.focusX, this.focusY);
        image.autoSize = false;
        image.size(rect.width, rect.height);
        image.pos(rect.x + image.pivotX, rect.y + image.pivotY);
        if (this.mode === "extend") this.onExtend?.(rect, host);
    }
}
