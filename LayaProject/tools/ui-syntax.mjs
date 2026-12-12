import ts from "typescript";

const uiTypes = new Set(["GWidget", "GTextField", "GButton", "GImage", "Label", "Image"]);
const display = /^(?:Laya\.(?:Node|Sprite|Text|Image|Button|Label|Box|Input|TextArea|List|View|Dialog|Scene|Animation|Clip|FontClip|ProgressBar|ScrollBar|Slider|Tab|Radio|CheckBox|ComboBox|ColorPicker|Tree|Panel|HTMLDivElement|GObject|GWidget|GTextField|GButton|GLoader|GImage|GList|GGraph|GGroup|GMovieClip|GLabel|GComboBox|GProgressBar|GSlider|GScrollBar|GTree|GTreeNode)|UI[A-Z]\w*|[\w$]+(?:Overlay|Widget|Button|Text|Image|Panel|View|Sprite|Label|Loader|List|Clip|Graph|Group|Component|Window|Dialog|Input|Node))$/;
const positions = new Set(["pos", "pivot", "setXY", "center", "addRelation", "removeRelation"]);
const tree = new Set(["addChild", "addChildren", "addChildAt"]);

function member(node) {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) return node.argumentExpression.text;
}

function unwrap(node) {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    return node;
}

// 只接受紧挨构造表达式的单点声明。固定窗口 Runtime 始终受更严格的规则约束。
function dynamic(node, type, file) {
    const comment = file.text.slice(node.getFullStart(), node.getStart(file));
    const match = /\/\*\s*@ui-dynamic\s+(decoration|effect|list)\s+([^*\r\n]+)\*\/\s*$/.exec(comment);
    return !!match?.[2].trim() && (match[1] === "list" || ["GImage", "Image", "GTextField", "Label"].includes(type));
}

export function inspectUISyntax(source, fixed = false) {
    const file = typeof source === "string" ? ts.createSourceFile("view.ts", source, ts.ScriptTarget.Latest, true) : source;
    const failures = [];
    function report(node, message) {
        const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
        failures.push((line + 1) + ":" + (character + 1) + " " + message);
    }
    function visit(node) {
        if (ts.isNewExpression(node)) {
            const target = unwrap(node.expression);
            const type = member(target);
            const native = type && unwrap(target.expression).getText(file) === "Laya";
            const name = native ? "Laya." + type : target.getText(file);
            if (fixed ? display.test(name) : native && uiTypes.has(type) && !dynamic(node, type, file)) {
                report(node, fixed ? "fixed UI Runtime must not create display node '" + name + "'. Declare it in .lh."
                    : "fixed UI nodes must come from .ls/.lh assets. Move " + name + " to its prefab or document a single dynamic creation.");
            }
        } else if (fixed && ts.isCallExpression(node)) {
            const name = member(unwrap(node.expression));
            if (positions.has(name) || tree.has(name)) {
                report(node, "fixed UI Runtime must not call '" + name + "()'. Declare the " + (tree.has(name) ? "display tree" : "position") + " in .lh.");
            }
        } else if (fixed) {
            const operand = ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
                && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? node.left
                : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
                    && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator) ? node.operand : null;
            const name = operand && member(unwrap(operand));
            if (name === "x" || name === "y") report(node, "fixed UI Runtime must not assign '" + name + "'. Declare the position in .lh.");
        }
        ts.forEachChild(node, visit);
    }
    visit(file);
    return failures;
}
