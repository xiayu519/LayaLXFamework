import type { AppService } from "../../application/lifecycle/AppService";

const pressedScale = .92;
const minimumPressMs = 55;
const reboundMs = 115;

class Press implements Laya.IHitArea {
    public readonly baseX: number;
    public readonly baseY: number;
    public readonly originalHitArea: Laya.IHitArea;
    public appliedX: number;
    public appliedY: number;
    public released?: number;
    private factor = 1;

    public constructor(public readonly node: Laya.GWidget,public readonly touchId: number,public readonly started: number) {
        this.baseX = this.appliedX = node.scaleX;
        this.baseY = this.appliedY = node.scaleY;
        this.originalHitArea = node.hitArea;
    }

    public scale(factor: number): void {
        this.factor = factor;
        this.node.scale(this.baseX * factor, this.baseY * factor);
        this.appliedX = this.node.scaleX;
        this.appliedY = this.node.scaleY;
    }

    public contains(x: number, y: number): boolean {
        const node = this.node;
        const pivotX = node.pivotX - (node.scrollRect?.x ?? 0);
        const pivotY = node.pivotY - (node.scrollRect?.y ?? 0);
        const originalX = pivotX + (x - pivotX) * this.factor;
        const originalY = pivotY + (y - pivotY) * this.factor;
        if (this.originalHitArea) return this.originalHitArea.contains(originalX, originalY, node);
        if (node.mouseThrough) return node.getGraphicBounds(false).contains(originalX, originalY);
        return originalX >= 0 && originalY >= 0 && originalX < node.width && originalY < node.height;
    }
}

/** 为用原生 CLICK 绑定的装饰型按钮提供统一按压反馈。 */
export class UIPressFeedback implements AppService {
    public readonly name = "ui-press-feedback";
    private readonly presses = new Map<Laya.GWidget, Press>();

    /** 组件停用时只卸载当前由按压临时包裹的那一份热区。 */
    public static wraps(active: Laya.IHitArea, area: Laya.IHitArea): boolean {
        return active instanceof Press && active.originalHitArea === area;
    }

    public start(): void {
        Laya.stage.on(Laya.Event.MOUSE_DOWN, this, this.onDown);
        Laya.stage.on(Laya.Event.BLUR, this, this.clear);
    }

    public stop(): void {
        Laya.stage.offAllCaller(this);
        this.clear();
    }

    private onDown(event: Laya.Event): void {
        if (event.button !== 0) return;
        let node = event.target as Laya.Node | null;
        while (node && !(node instanceof Laya.GButton) && !node.hasListener(Laya.Event.CLICK)) node = node.parent;
        if (!(node instanceof Laya.GWidget) || node instanceof Laya.GList || node.grayed || node.alpha <= 0) return;
        if (node instanceof Laya.GButton && node.downEffect !== 0) return;
        const wasIdle = this.presses.size === 0;
        const previous = this.presses.get(node);
        if (previous) this.restore(node, previous);
        const press = new Press(node, event.touchId, Laya.Browser.now());
        node.hitArea = press;
        press.scale(pressedScale);
        this.presses.set(node, press);
        if (wasIdle) Laya.timer.frameLoop(1, this, this.update);
    }

    private update(): void {
        const now = Laya.Browser.now();
        for (const [node, press] of this.presses) {
            if (node.destroyed || !node.displayedInStage || !node.visible || node.grayed || node.hitArea !== press || node.scaleX !== press.appliedX || node.scaleY !== press.appliedY) {
                this.restore(node, press);
                continue;
            }
            const touch = Laya.InputManager.touches.find(value => value.touchId === press.touchId);
            if (press.released === undefined && !touch) {
                press.released = Math.max(now, press.started + minimumPressMs);
            }
            if (press.released === undefined || now < press.released) continue;
            const progress = (now - press.released) / reboundMs;
            if (progress >= 1) this.restore(node, press);
            else press.scale(pressedScale + (1 - pressedScale) * Laya.Ease.backOut(progress, 0, 1, 1));
        }
        if (!this.presses.size) Laya.timer.clear(this, this.update);
    }

    private restore(node: Laya.GWidget, press: Press): void {
        if (!node.destroyed) {
            if (node.hitArea === press) node.hitArea = press.originalHitArea;
            node.scale(node.scaleX === press.appliedX ? press.baseX : node.scaleX, node.scaleY === press.appliedY ? press.baseY : node.scaleY);
        }
        this.presses.delete(node);
    }

    private clear(): void {
        for (const [node, press] of this.presses) this.restore(node, press);
        Laya.timer.clear(this, this.update);
    }
}
