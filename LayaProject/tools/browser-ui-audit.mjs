/** 在真实发布页检查当前可见 UI，然后在独立宿主验证组件，结束时销毁测试树。 */
export async function runUIAudit(validation, mode = "all") {
    const { Laya, lx } = globalThis;
    const { UIHitArea, UIBackgroundFitter, UITextEffects } = lx.ui.components;
    const { stage, InputManager } = Laya;
    const frame = () => new Promise(resolve => Laya.timer.frameOnce(1, null, resolve));
    const assert = (value, detail) => { if (!value) throw Error("UI audit: " + detail); };
    const warnings = [], checks = [];
    const min = validation.uiAudit?.minimumTarget ?? 32;
    const hit = (x, y) => InputManager.inst.getSpriteUnderPoint(stage, x, y);
    const global = (node, x, y) => node.localToGlobal(new Laya.Point(x, y));
    const buttons = [];
    let texts = 0;
    function visit(node, path) {
        if (!node.visible || !node.activeInHierarchy || node.destroyed) return;
        if (node instanceof Laya.GButton && node.mouseEnabled && !node.grayed) {
            const area = node.hitArea instanceof UIHitArea ? node.hitArea.bounds() : node;
            const x = area === node ? 0 : area.x, y = area === node ? 0 : area.y;
            const corners = [global(node, x, y), global(node, x + area.width, y),
                global(node, x, y + area.height), global(node, x + area.width, y + area.height)];
            const xs = corners.map(point => point.x), ys = corners.map(point => point.y);
            const left = Math.min(...xs), top = Math.min(...ys);
            const right = Math.max(...xs), bottom = Math.max(...ys);
            if (mode === "all" || mode === "responsive") {
                if (left < -1 || top < -1 || right > stage.width + 1 || bottom > stage.height + 1) warnings.push({ path, issue: "outside-stage" });
            }
            if (mode === "all" || mode === "interaction") {
                if (Math.min(right - left, bottom - top) < min) warnings.push({ path, issue: "small-target" });
                const result = hit((left + right) / 2, (top + bottom) / 2);
                if (!result || (node !== result && !node.contains(result))) warnings.push({ path, issue: "occluded", by: result?.name });
                if (node.hitArea instanceof UIHitArea) {
                    const edges = [[x + 1, y + area.height / 2], [x + area.width - 1, y + area.height / 2],
                        [x + area.width / 2, y + 1], [x + area.width / 2, y + area.height - 1]];
                    const clipped = edges.some(([ax, ay]) => {
                        const pt = global(node, ax, ay);
                        const target = hit(pt.x, pt.y);
                        return !target || (target !== node && !node.contains(target));
                    });
                    if (clipped) warnings.push({ path, issue: "clipped-or-blocked-edge" });
                }
                for (const other of buttons) {
                    if (other.parent === node.parent && other.left < right && left < other.right && top < other.bottom && other.top < bottom) {
                        warnings.push({ path, issue: "overlap", with: other.path });
                    }
                }
            }
            buttons.push({ left, top, right, bottom, parent: node.parent, path });
        }
        if (node instanceof Laya.GTextField && node.text && (mode === "all" || mode === "responsive")) {
            texts++;
            if (node.textWidth > node.width + 1 || node.textHeight > node.height + 1) warnings.push({ path, issue: "text-overflow" });
        }
        let index = 0;
        for (const child of node.children ?? []) visit(child, path + "/" + (child.name || child.constructor.name) + "[" + index++ + "]");
    }
    await frame();
    if (mode !== "lifecycle") visit(stage, "stage");
    const host = stage.addChild(new Laya.GWidget());
    host.size(240, 240).pos(10, 10);
    host.zOrder = 100000;
    const before = UITextEffects.snapshot();
    try {
        if (mode === "all" || mode === "interaction") {
            const node = host.addChild(new Laya.GButton());
            node.size(20, 20).pos(50, 50);
            node.mouseEnabled = true;
            const area = node.addComponent(UIHitArea);
            area.minWidth = 56;
            area.minHeight = 44;
            const probe = x => {
                const pt = global(node, x, 10);
                const found = hit(pt.x, pt.y);
                return found === node || !!(found && node.contains(found));
            };
            await frame();
            assert(probe(-16) && !probe(-20), "expanded border / neighbor");
            node.size(80, 20);
            assert(!probe(-16) && probe(76), "resize");
            area.enabled = false;
            assert(!node.hitArea, "disabled hit area");
            const original = new Laya.Rectangle(1, 1, 4, 4);
            node.hitArea = original;
            area.enabled = true;
            assert(node.hitArea === original, "custom shape replaced");
            area.enabled = false;
            node.hitArea = null;
            area.enabled = true;
            node.size(20, 20);
            node.mouseEnabled = false;
            assert(!probe(-16), "disabled button");
            node.destroy();
            checks.push("native-hit", "resize-reuse", "custom-shape");
        }
        if (mode === "all" || mode === "responsive") {
            const fit = UIBackgroundFitter.fit;
            for (const [w, h] of [[stage.width, stage.height], [320, 800], [1024, 768], [640, 360]]) {
                const cover = fit("cover", w, h, 100, 200);
                const focus = fit("focus", w, h, 100, 200, 0.1, 0.95);
                const contain = fit("contain", w, h, 100, 200);
                for (const r of [cover, focus]) assert(r.x <= 0.01 && r.y <= 0.01 && r.x + r.width >= w - 0.01
                    && r.y + r.height >= h - 0.01, "background coverage");
                assert(contain.width <= w + 0.01 && contain.height <= h + 0.01, "contain");
                assert(Math.abs(fit("fitWidth", w, h, 100, 200).width - w) < 0.01, "width fit");
                assert(Math.abs(fit("fitHeight", w, h, 100, 200).height - h) < 0.01, "height fit");
            }
            const image = host.addChild(new Laya.GImage());
            const fitter = host.addComponent(UIBackgroundFitter);
            const texture = await Laya.loader.load("/__lx_probe_fast.png");
            let renders = 0;
            fitter.mode = "extend";
            fitter.image = image;
            fitter.onExtend = () => renders++;
            image.texture = texture;
            fitter.refresh();
            fitter.refresh();
            assert(renders === 1 && image.width > 0, "layout cache");
            host.size(220, 100);
            await frame();
            assert(renders === 2 && image.height <= 100, "resize event");
            image.destroy();
            fitter.destroy();
            Laya.loader.clearRes("/__lx_probe_fast.png");
            checks.push("responsive-background", "resize-cache");
        }
        if (mode === "all" || mode === "lifecycle") {
            for (let i = 0; i < 5; i++) {
                const labels = Array.from({ length: 2 }, () => {
                    const label = host.addChild(new Laya.GTextField());
                    label.fitContent = 0;
                    label.size(200, 55);
                    label.fontSize = 18;
                    label.text = "Audit " + i;
                    const fx = label.addComponent(UITextEffects);
                    fx.innerWidth = 1;
                    fx.outerWidth = 1;
                    fx.bottomColor = "#1c70ce";
                    fx.refresh();
                    return label;
                });
                await frame();
                const active = UITextEffects.snapshot();
                assert(active.runs === before.runs + 1 && active.users === before.users + 2, "text run reuse " + JSON.stringify([active, ...labels.map(l => [l.width,l.height,l.text,l.padding,l.textIns.html,l.textIns.ubb,l.textIns.visible,l.letterSpacing,l.font,l.fontSize,l.fitContent])]));
                labels[0].destroy();
                labels[1].text = "one\ntwo";
                await frame();
                assert(labels[1].textIns.visible, "multiline fallback");
                labels[1].destroy();
                await frame();
                assert(JSON.stringify(UITextEffects.snapshot()) === JSON.stringify(before), "text texture leak");
            }
            checks.push("text-cache", "fallback", "owner-cleanup");
        }
    } finally { host.destroy(); await frame(); }
    if (validation.uiAudit?.failOnWarnings && warnings.length) throw Error("UI warnings " + JSON.stringify(warnings.slice(0, 20)));
    return { passed: true, mode, checks, viewport: [stage.width, stage.height], buttons: buttons.length, texts,
        warningCount: warnings.length, warnings: warnings.slice(0, 50) };
}

export default validation => "(" + runUIAudit.toString() + ")(" + JSON.stringify(validation) + ","
    + JSON.stringify(process.env.LX_UI_AUDIT_MODE ?? "all") + ")";
