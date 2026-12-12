import type ts from "typescript";

export function inspectUISyntax(source: string | ts.SourceFile, fixed?: boolean): string[];
