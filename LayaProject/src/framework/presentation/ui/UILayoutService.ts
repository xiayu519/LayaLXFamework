export type UIWindowLayout = "fullscreen" | "safe-screen" | "center-popup";

export interface UIHostRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface UIHostViewport {
    readonly width: number;
    readonly height: number;
    readonly safeArea?: UIHostRect;
    readonly topRightAvoidance?: UIHostRect;
}

export interface UIHostViewportProvider {
    readonly viewport: UIHostViewport;
}

export interface UILayoutRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface UILayoutSnapshot {
    readonly viewport: UILayoutRect;
    readonly safeArea: UILayoutRect;
    /** 从宿主顶部保留 UI 的下方开始，例如微信菜单胶囊下方。 */
    readonly topSafeArea: UILayoutRect;
    /** 转换到当前宿主坐标的真实保留区域。不含额外留白。 */
    readonly topRightAvoidance?: UILayoutRect;
}

export const UI_LAYOUT_NODE_NAMES = Object.freeze({
    full: "full",
    safeContent: "safeContent",
    top: "top",
    mid: "mid",
    bottom: "bottom",
});

const EMPTY_RECT: UILayoutRect = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });

const EMPTY_LAYOUT: UILayoutSnapshot = Object.freeze({
    viewport: EMPTY_RECT,
    safeArea: EMPTY_RECT,
    topSafeArea: EMPTY_RECT,
});

export class UILayoutService {
    public readonly name = "ui-layout";
    private readonly listeners = new Set<(snapshot: UILayoutSnapshot) => void>();
    private readonly intrinsicSizes = new WeakMap<Laya.GWidget, Readonly<{ width: number; height: number }>>();
    private currentValue = EMPTY_LAYOUT;
    private started = false;

    public constructor(
        private readonly platform: UIHostViewportProvider,
        private readonly topAvoidanceGap = 8,
    ) {
        if (!Number.isFinite(topAvoidanceGap) || topAvoidanceGap < 0) {
            throw new Error("topAvoidanceGap must be a non-negative finite number.");
        }
    }

    public start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        void Laya.GRoot?.inst;
        const stage = Laya.stage;
        const resizeEvent = Laya.Event?.RESIZE;
        if (stage && resizeEvent) {
            stage.on(resizeEvent, this, this.refresh);
        }
        this.refresh();
    }

    public stop(): void {
        if (!this.started) {
            return;
        }
        this.started = false;
        const stage = Laya.stage;
        const resizeEvent = Laya.Event?.RESIZE;
        if (stage && resizeEvent) {
            stage.off(resizeEvent, this, this.refresh);
        }
        this.listeners.clear();
    }

    public snapshot(): UILayoutSnapshot {
        return this.currentValue;
    }

    /** 将平台安全区裁剪到屏幕空间宿主内，并转换为宿主局部坐标。 */
    public snapshotForHost(host: UIHostRect): UILayoutSnapshot {
        const clip = (area: UILayoutRect): UILayoutRect => {
            const x = clamp(area.x - host.x, 0, host.width);
            const y = clamp(area.y - host.y, 0, host.height);
            const right = clamp(area.x + area.width - host.x, x, host.width);
            const bottom = clamp(area.y + area.height - host.y, y, host.height);
            return freezeRect(x, y, right - x, bottom - y);
        };
        const avoidance = this.currentValue.topRightAvoidance;
        const clipped = avoidance && clip(avoidance);
        const blocked = clipped && clipped.width > 0 && clipped.height > 0 ? clipped : undefined;
        const safeArea = clip(this.currentValue.safeArea);
        return Object.freeze({
            viewport: freezeRect(0, 0, host.width, host.height),
            safeArea,
            // 仅避让与宿主横向相交的区域，保留紧靠胶囊下方的间距。
            topSafeArea: avoidance && !intersectsHorizontally(avoidance, host)
                ? safeArea : clip(this.currentValue.topSafeArea),
            ...(blocked ? { topRightAvoidance: blocked } : {}),
        });
    }

    public subscribe(listener: (snapshot: UILayoutSnapshot) => void): () => void {
        const alreadyRegistered = this.listeners.has(listener);
        this.listeners.add(listener);
        try {
            if (this.currentValue.viewport.width > 0 && this.currentValue.viewport.height > 0) {
                listener(this.currentValue);
            }
        } catch (error) {
            // 首次通知失败时，调用方拿不到解除函数；撤销本次新登记，保留此前的订阅。
            if (!alreadyRegistered) {
                this.listeners.delete(listener);
            }
            throw error;
        }
        return () => this.listeners.delete(listener);
    }

    public readonly refresh = (): void => {
        const next = createLayoutSnapshot(this.platform.viewport, this.topAvoidanceGap);
        if (sameLayout(this.currentValue, next)) {
            return;
        }
        this.currentValue = next;
        for (const listener of this.listeners) {
            listener(next);
        }
    };

    public apply(window: Laya.GWindow, mode: UIWindowLayout): void {
        this.refresh();
        const layout = this.currentValue;
        if (layout.viewport.width <= 0 || layout.viewport.height <= 0) {
            return;
        }
        const target = mode === "safe-screen" ? layout.topSafeArea : layout.viewport;
        setRect(window, target);
        this.applyView(window.contentPane, mode, true);
    }

    /** 直接在场景的屏幕空间 uiRoot 下布局原生 Runtime 预制体。 */
    public applyView(pane: Laya.GWidget, mode: UIWindowLayout = "fullscreen", inWindow = false,
        hostLayout?: UILayoutSnapshot, safeContentMode: "top-only" | "inset" = "top-only"): void {
        this.refresh();
        const layout = hostLayout ?? this.currentValue;
        if (layout.viewport.width <= 0 || layout.viewport.height <= 0) {
            return;
        }
        const target = mode === "safe-screen" ? layout.topSafeArea : layout.viewport;
        setRect(pane, freezeRect(0, 0, target.width, target.height));
        if (!inWindow) {
            pane.x = target.x;
            pane.y = target.y;
        }
        if (mode === "fullscreen" || mode === "center-popup") {
            this.applyFullScreenShell(pane, layout, mode === "fullscreen" && safeContentMode === "inset");
        }
        if (mode === "center-popup") {
            const full = childWidget(pane, UI_LAYOUT_NODE_NAMES.full);
            if (full) {
                setRect(full, layout.viewport);
            }
            const safe = childWidget(pane, UI_LAYOUT_NODE_NAMES.safeContent);
            const mid = safe && childWidget(safe, UI_LAYOUT_NODE_NAMES.mid);
            if (!safe || !mid) {
                throw new Error("center-popup requires safeContent/mid under its fullscreen root.");
            }
            this.fitContent(mid, layout.topSafeArea);
            // 空白全屏容器将输入传给 GRoot.modalLayer；卡片内部自行接收点击。
            pane.mouseThrough = safe.mouseThrough = true;
            mid.mouseThrough = false;
            mid.mouseEnabled = true;
            if (full) {
                full.mouseThrough = true;
            }
        }
    }

    private applyFullScreenShell(pane: Laya.GWidget, layout: UILayoutSnapshot, inset: boolean): void {
        const full = childWidget(pane, UI_LAYOUT_NODE_NAMES.full);
        if (full) {
            setRect(full, layout.viewport);
        }
        const safe = childWidget(pane, UI_LAYOUT_NODE_NAMES.safeContent);
        if (!safe) {
            return;
        }
        // 仅修改显式槽位，子节点由 IDE Relation 处理。inset 下 top 使用内容区局部原点。
        setRect(safe, inset ? layout.topSafeArea : layout.viewport);
        const top = childWidget(safe, UI_LAYOUT_NODE_NAMES.top);
        if (top) {
            const size = this.captureSize(top);
            setRect(top, freezeRect(
                inset ? 0 : layout.topSafeArea.x,
                inset ? 0 : layout.topSafeArea.y,
                layout.topSafeArea.width,
                Math.min(size.height, layout.topSafeArea.height),
            ));
        }
    }

    private fitContent(widget: Laya.GWidget, area: UILayoutRect): void {
        const size = this.captureSize(widget);
        const scale = fitScale(size.width, size.height, area.width, area.height);
        const position = centeredRect(area, size.width * scale, size.height * scale);
        setRect(widget, freezeRect(position.x, position.y, size.width, size.height));
        widget.scaleX = widget.scaleY = scale;
    }

    private captureSize(widget: Laya.GWidget): Readonly<{ width: number; height: number }> {
        let size = this.intrinsicSizes.get(widget);
        if (!size) {
            size = Object.freeze({ width: finiteSize(widget.width), height: finiteSize(widget.height) });
            this.intrinsicSizes.set(widget, size);
        }
        return size;
    }
}

function createLayoutSnapshot(
    platformViewport: UIHostViewport,
    topAvoidanceGap: number,
): UILayoutSnapshot {
    const root = Laya.GRoot?.inst;
    const stage = Laya.stage;
    const width = finiteSize(stage?.width) || finiteSize(root?.width);
    const height = finiteSize(stage?.height) || finiteSize(root?.height);
    if (width <= 0 || height <= 0) {
        return EMPTY_LAYOUT;
    }

    const viewport = freezeRect(0, 0, width, height);
    const rotation=stage?.canvasDegree??0;
    const safeArea = mapPlatformRect(platformViewport.safeArea, platformViewport.width, platformViewport.height, viewport,rotation)
        ?? viewport;
    const avoidance = mapPlatformRect(
        platformViewport.topRightAvoidance,
        platformViewport.width,
        platformViewport.height,
        viewport,
        rotation,
    );
    let topY = safeArea.y;
    if (avoidance && intersectsHorizontally(avoidance, safeArea) && avoidance.y < safeArea.y + safeArea.height) {
        topY = clamp(avoidance.y + avoidance.height + topAvoidanceGap, safeArea.y, safeArea.y + safeArea.height);
    }
    const topSafeArea = freezeRect(safeArea.x, topY, safeArea.width, safeArea.y + safeArea.height - topY);
    return Object.freeze({ viewport, safeArea, topSafeArea,
        ...(avoidance ? { topRightAvoidance: avoidance } : {}) });
}

function mapPlatformRect(
    source: UIHostRect | undefined,
    platformWidth: number,
    platformHeight: number,
    viewport: UILayoutRect,
    rotation: number,
): UILayoutRect | undefined {
    if (!source || ![platformWidth, platformHeight, source.width, source.height].every(value => Number.isFinite(value) && value > 0)
        || !Number.isFinite(source.x) || !Number.isFinite(source.y)) {
        return undefined;
    }
    const x0=source.x/platformWidth,x1=(source.x+source.width)/platformWidth;
    const y0=source.y/platformHeight,y1=(source.y+source.height)/platformHeight;
    // 宿主报告的是设备方向，舞台强制转向后按引擎实际 Canvas 旋转反算四条边。
    const bounds=rotation===-90?[1-y1,x0,1-y0,x1]:rotation===90?[y0,1-x1,y1,1-x0]:[x0,y0,x1,y1];
    const left = clamp(bounds[0] * viewport.width, 0, viewport.width);
    const top = clamp(bounds[1] * viewport.height, 0, viewport.height);
    const right = clamp(bounds[2] * viewport.width, left, viewport.width);
    const bottom = clamp(bounds[3] * viewport.height, top, viewport.height);
    return right > left && bottom > top ? freezeRect(left, top, right - left, bottom - top) : undefined;
}

function centeredRect(area: UILayoutRect, width: number, height: number): UILayoutRect {
    return freezeRect(
        area.x + (area.width - width) / 2,
        area.y + (area.height - height) / 2,
        width,
        height,
    );
}

function fitScale(width: number, height: number, availableWidth: number, availableHeight: number): number {
    const widthScale = width > 0 ? availableWidth / width : 1;
    const heightScale = height > 0 ? availableHeight / height : 1;
    return Math.max(0, Math.min(1, widthScale, heightScale));
}

function childWidget(parent: Laya.GWidget, name: string): Laya.GWidget | undefined {
    const child = parent.getChildByName(name);
    return child instanceof Laya.GWidget ? child : undefined;
}

function setRect(widget: Laya.GWidget, rect: UILayoutRect): void {
    widget.x = rect.x;
    widget.y = rect.y;
    widget.width = rect.width;
    widget.height = rect.height;
}

function freezeRect(x: number, y: number, width: number, height: number): UILayoutRect {
    return Object.freeze({ x, y, width, height });
}

function finiteSize(value: number | undefined): number {
    return Number.isFinite(value) && value! > 0 ? value! : 0;
}

function clamp(value: number, minimum: number, maximum: number): number {
    return Math.max(minimum, Math.min(maximum, Number.isFinite(value) ? value : minimum));
}

function intersectsHorizontally(left: UILayoutRect, right: UILayoutRect): boolean {
    return left.x < right.x + right.width && left.x + left.width > right.x;
}

function sameLayout(left: UILayoutSnapshot, right: UILayoutSnapshot): boolean {
    return sameRect(left.viewport, right.viewport)
        && sameRect(left.safeArea, right.safeArea)
        && sameRect(left.topSafeArea, right.topSafeArea)
        && sameRect(left.topRightAvoidance ?? EMPTY_RECT, right.topRightAvoidance ?? EMPTY_RECT);
}

function sameRect(left: UILayoutRect, right: UILayoutRect): boolean {
    return left.x === right.x && left.y === right.y
        && left.width === right.width && left.height === right.height;
}
