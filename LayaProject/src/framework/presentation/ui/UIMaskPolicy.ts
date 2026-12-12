/** 使用内容面板的局部矩形，面板空白、旋转和缩放均按同一坐标系判断。 */
export function insideMaskContent(panel: Laya.Sprite | null | undefined, event: Laya.Event): boolean {
    if (!panel || panel.destroyed || !panel.visible || !panel.activeInHierarchy) return false;
    const point = panel.globalToLocal(new Laya.Point(event.stageX, event.stageY));
    return point.x >= 0 && point.y >= 0 && point.x < panel.width && point.y < panel.height;
}

export function fitModalMask(mask: Laya.Sprite, root: Laya.Sprite, scope: "host" | "stage" = "host"): void {
    if (scope === "host") {
        mask.pos(0, 0).size(root.width, root.height);
        return;
    }
    const { width, height } = Laya.stage;
    const points = [[0, 0], [width, 0], [0, height], [width, height]]
        .map(([x, y]) => root.globalToLocal(new Laya.Point(x, y)));
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    mask.pos(x, y).size(Math.max(...xs) - x, Math.max(...ys) - y);
}
