import { UIPressFeedback } from "./UIPressFeedback";

const { regClass, property } = Laya;

/** 原生命中测试传入局部坐标。按需读取尺寸，复用、缩放及布局变化无需重装。 */
@regClass()
export class UIHitArea extends Laya.Script implements Laya.IHitArea {
    @property({ type: Number, caption: "最小点击宽度" }) public minWidth = 0;
    @property({ type: Number, caption: "最小点击高度" }) public minHeight = 0;
    @property({ type: Number, caption: "左扩展" }) public left = 0;
    @property({ type: Number, caption: "右扩展" }) public right = 0;
    @property({ type: Number, caption: "上扩展" }) public top = 0;
    @property({ type: Number, caption: "下扩展" }) public bottom = 0;
    @property({ type: Boolean, caption: "最小尺寸随节点缩放" }) public scaleWithOwner = true;
    @property({ type: Boolean, caption: "保留已有自定义形状" }) public preserveCustom = true;
    @property({ type: Boolean, caption: "显示热区边界" }) public debug = false;

    private previous!: Laya.IHitArea;
    private installed = false;
    private readonly rect = new Laya.Rectangle();
    private outline?: Laya.Sprite;
    private lastBounds = "";
    private readonly expandedTouches = new Set<number>();

    public override onEnable(): void {
        const node = this.owner as Laya.Sprite;
        if (node.hitArea && this.preserveCustom) return;
        this.previous = node.hitArea;
        this.installed = true;
        node.hitArea = this;
        node.on(Laya.Event.MOUSE_DOWN, this, this.trackExpandedTouch);
        if (this.debug) {
            this.outline = node.addChild(new Laya.Sprite());
            this.outline.mouseEnabled = false;
            this.drawOutline();
            Laya.timer.frameLoop(1, this, this.drawOutline);
        }
    }

    public override onDisable(): void {
        const node = this.owner as Laya.Sprite;
        if (this.installed && !node.destroyed) {
            node.off(Laya.Event.MOUSE_DOWN, this, this.trackExpandedTouch);
            if (node.hitArea === this || UIPressFeedback.wraps(node.hitArea, this)) node.hitArea = this.previous;
        }
        // Laya 在按下时已锁定点击目标，仅移除 hitArea 不会取消这一次点击。
        for (const id of this.expandedTouches) Laya.InputManager.cancelClick(id);
        this.clearTouches();
        this.installed = false;
        Laya.timer.clear(this, this.drawOutline);
        this.outline?.destroy();
        this.outline = undefined;
        this.lastBounds = "";
    }

    private trackExpandedTouch(event: Laya.Event): void {
        const node = this.owner as Laya.Sprite;
        if (event.target !== node || event.button !== 0) return;
        const { x, y } = node.globalToLocal(new Laya.Point(event.stageX, event.stageY));
        if (this.previous ? this.previous.contains(x, y, node)
            : x >= 0 && y >= 0 && x < node.width && y < node.height) return;
        if (!this.expandedTouches.size) {
            Laya.stage.on(Laya.Event.MOUSE_UP, this, this.finishTouch);
            Laya.stage.on(Laya.Event.BLUR, this, this.clearTouches);
        }
        this.expandedTouches.add(event.touchId);
    }

    private finishTouch(event: Laya.Event): void {
        this.expandedTouches.delete(event.touchId);
        if (!this.expandedTouches.size) this.clearTouches();
    }

    private clearTouches(): void {
        this.expandedTouches.clear();
        Laya.stage.off(Laya.Event.MOUSE_UP, this, this.finishTouch);
        Laya.stage.off(Laya.Event.BLUR, this, this.clearTouches);
    }

    public bounds(): Laya.Rectangle {
        const node = this.owner as Laya.Sprite;
        const sx = this.scaleWithOwner ? 1 : Math.abs(node.globalScaleX) || 1;
        const sy = this.scaleWithOwner ? 1 : Math.abs(node.globalScaleY) || 1;
        const w = Math.max(0, (this.minWidth / sx - node.width) / 2);
        const h = Math.max(0, (this.minHeight / sy - node.height) / 2);
        const x = -w - Math.max(0, this.left), y = -h - Math.max(0, this.top);
        return this.rect.setTo(x, y, node.width + w - x + Math.max(0, this.right),
            node.height + h - y + Math.max(0, this.bottom));
    }

    public contains(x: number, y: number, node: Laya.Sprite): boolean {
        if (!this.installed) return this.previous ? this.previous.contains(x, y, node)
            : x >= 0 && y >= 0 && x < node.width && y < node.height;
        return node.width > 0 && node.height > 0 && this.bounds().contains(x, y);
    }

    private drawOutline(): void {
        if (!this.outline || this.outline.destroyed) return;
        const { x, y, width, height } = this.bounds();
        const key = [x, y, width, height].join(",");
        if (key === this.lastBounds) return;
        this.lastBounds = key;
        this.outline.graphics.clear();
        this.outline.graphics.drawRect(x, y, width, height, null, "#00d6fb", 1);
    }
}
