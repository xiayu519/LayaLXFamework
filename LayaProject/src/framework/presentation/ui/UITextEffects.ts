const { property, regClass } = Laya;

interface TextRun {
    readonly texture: Laya.Texture;
    readonly bytes: number;
    users: number;
}

/** 按已排版的整行复用字形，保留连字和组合字符。只拥有自己创建的纹理。 */
const runs = new Map<string, TextRun>();
const maxBytes = 8 * 1024 * 1024;
let liveBytes = 0;

function acquire(key: string, label: Laya.GTextField, effect: UITextEffects, width: number, height: number): TextRun | undefined {
    const cached = runs.get(key);
    if (cached) { cached.users++; return cached; }
    const bytes = width * height * 4;
    if (width > 2048 || height > 2048 || bytes + liveBytes > maxBytes) return;
    const canvas = Laya.Browser.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context || !context.createLinearGradient) return;
    context.font = (label.italic ? "italic " : "") + (label.bold ? "bold " : "") + label.fontSize + "px " + (label.font || "sans-serif");
    const edge = effect.outerWidth + effect.innerWidth + 1;
    const measured = context.measureText(label.text).width;
    const [top, right, bottom, left] = label.padding;
    const w = width - left - right, h = height - top - bottom;
    if (measured + edge * 2 > w || label.fontSize + edge * 2 > h) return;
    const x = left + (label.align === "center" ? (w - measured) / 2 : label.align === "right" ? w - measured - edge : edge);
    const y = top + (label.valign === "middle" ? h / 2 : label.valign === "bottom" ? h - label.fontSize / 2 - edge
        : label.fontSize / 2 + edge);
    context.textBaseline = "middle";
    context.lineJoin = "round";
    const stroke = (radius: number, color: string): void => {
        context.lineWidth = radius * 2;
        context.strokeStyle = color;
        context.strokeText(label.text, x, y);
    };
    if (effect.outerWidth) stroke(effect.outerWidth + effect.innerWidth, effect.outerColor);
    if (effect.innerWidth) stroke(effect.innerWidth, effect.innerColor);
    const gradient = context.createLinearGradient(0, y - label.fontSize / 2, 0, y + label.fontSize / 2);
    gradient.addColorStop(0, effect.topColor);
    gradient.addColorStop(1, effect.bottomColor);
    context.fillStyle = gradient;
    context.fillText(label.text, x, y);
    const bitmap = new Laya.Texture2D(width, height, Laya.TextureFormat.R8G8B8A8, false, false, true, true);
    try {
        bitmap.setImageData(canvas, true, false);
        const run = { users: 1, texture: new Laya.Texture(bitmap), bytes };
        runs.set(key, run);
        liveBytes += bytes;
        return run;
    } catch (error) {
        bitmap.destroy();
        throw error;
    }
}

/** 可选单行文字特效。能力不足或复杂排版时保持 Laya 原生文字。 */
@regClass()
export class UITextEffects extends Laya.Script {
    @property({ type: String, caption: "顶部颜色" }) public topColor = "#ffffff";
    @property({ type: String, caption: "底部颜色" }) public bottomColor = "#ffffff";
    @property({ type: Number, caption: "内描边" }) public innerWidth = 0;
    @property({ type: String, caption: "内描边颜色" }) public innerColor = "#000000";
    @property({ type: Number, caption: "外描边" }) public outerWidth = 0;
    @property({ type: String, caption: "外描边颜色" }) public outerColor = "#ffffff";
    private key = "";
    private layer?: Laya.Sprite;
    private label?: Laya.GTextField;
    private nativeVisible = true;

    public static snapshot(): { runs: number; bytes: number; users: number } {
        let users = 0;
        for (const run of runs.values()) users += run.users;
        return { runs: runs.size, bytes: liveBytes, users };
    }

    public override onEnable(): void {
        if (!(this.owner instanceof Laya.GTextField)) return;
        this.label = this.owner;
        this.nativeVisible = this.label.textIns.visible;
        this.label.on(Laya.Event.RESIZE, this, this.invalidate);
        this.label.textIns.on(Laya.Event.CHANGE, this, this.invalidate);
        this.invalidate();
    }

    private invalidate(): void { Laya.timer.callLater(this, this.refresh); }

    public refresh(): void {
        const label = this.label;
        if (!label || label.destroyed) return;
        const width = Math.ceil(label.width), height = Math.ceil(label.height);
        const eligible = this.nativeVisible && label.text && width > 0 && height > 0
            && !/[\r\n]/.test(label.text) && !label.textIns.html && !label.textIns.ubb
            && !label.letterSpacing && label.padding?.length === 4
            && this.innerWidth >= 0 && this.outerWidth >= 0;
        const key = eligible ? JSON.stringify([label.text, label.font, label.fontSize, label.bold, label.italic,
            label.align, label.valign, label.padding, width, height, this.topColor, this.bottomColor, this.innerColor, this.innerWidth,
            this.outerColor, this.outerWidth]) : "";
        if (this.key === key) return;
        this.release();
        if (!key) return;
        try {
            const run = acquire(key, label, this, width, height);
            if (!run) return;
            this.key = key;
            this.layer = label.addChild(new Laya.Sprite());
            this.layer.mouseEnabled = false;
            this.layer.texture = run.texture;
            label.textIns.visible = false;
        } catch {
            this.release();
        }
    }

    public override onDisable(): void {
        Laya.timer.clearCallLater(this, this.refresh);
        this.label?.off(Laya.Event.RESIZE, this, this.invalidate);
        this.label?.textIns?.off(Laya.Event.CHANGE, this, this.invalidate);
        this.release();
        this.label = undefined;
    }

    private release(): void {
        if (!this.key) return;
        this.layer?.destroy();
        this.layer = undefined;
        if (this.label && !this.label.destroyed) this.label.textIns.visible = this.nativeVisible;
        const run = runs.get(this.key)!;
        if (--run.users === 0) {
            runs.delete(this.key);
            liveBytes -= run.bytes;
            const bitmap = run.texture.bitmap;
            run.texture.destroy();
            bitmap.destroy();
        }
        this.key = "";
    }
}
