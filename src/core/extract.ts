import ts from "typescript";
import type { Declaration, Extraction, Field, ParseError, Shape } from "./types.ts";

type Node = ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.EnumDeclaration;

const unknown = (reason: string): Shape => ({ kind: "unknown", reason });
const primitive = (name: string): Shape => ({ kind: "primitive", name });

function syntaxErrors(source: string): ParseError[] {
  const result = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  });
  return (result.diagnostics ?? []).map((d) => ({
    line: d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 1,
    message: ts.flattenDiagnosticMessageText(d.messageText, " "),
  }));
}

/** Reads the type declarations in one snippet and turns each into a comparable shape. */
export function extract(source: string): Extraction {
  const file = ts.createSourceFile("jobs.ts", source, ts.ScriptTarget.Latest, true);
  const nodes = new Map<string, Node>();
  for (const statement of file.statements) {
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      nodes.set(statement.name.text, statement);
    }
  }

  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const referenced = new Set<string>();

  for (const [owner, node] of nodes) {
    const visit = (child: ts.Node) => {
      let name: string | undefined;
      if (ts.isTypeReferenceNode(child)) name = child.typeName.getText(file);
      if (ts.isExpressionWithTypeArguments(child)) name = child.expression.getText(file);
      if (name && name !== owner && nodes.has(name)) referenced.add(name);
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(node, visit);
  }

  function declared(name: string, seen: Set<string>): Shape {
    const node = nodes.get(name);
    if (!node) return unknown(`\`${name}\` is not defined in this snippet.`);
    if (seen.has(name)) return unknown(`\`${name}\` refers to itself, which is not supported yet.`);
    const next = new Set(seen).add(name);

    if (ts.isEnumDeclaration(node)) return enumShape(node);
    if (node.typeParameters?.length) return unknown(`\`${name}\` is generic, which is not supported yet.`);
    if (ts.isTypeAliasDeclaration(node)) return toShape(node.type, next);

    const bases = (node.heritageClauses ?? []).flatMap((clause) =>
      clause.types.map((t) => declared(t.expression.getText(file), next)),
    );
    return merge([...bases, members(node.members, next)]);
  }

  function enumShape(node: ts.EnumDeclaration): Shape {
    let counter = 0;
    const values: Shape[] = [];
    for (const member of node.members) {
      const init = member.initializer;
      if (init && ts.isStringLiteral(init)) {
        values.push({ kind: "literal", base: "string", value: JSON.stringify(init.text) });
      } else if (!init || ts.isNumericLiteral(init)) {
        if (init) counter = Number(init.text);
        values.push({ kind: "literal", base: "number", value: String(counter) });
        counter += 1;
      } else {
        return unknown(`Enum \`${node.name.text}\` has a computed value.`);
      }
    }
    return union(values);
  }

  function members(list: ts.NodeArray<ts.TypeElement>, seen: Set<string>): Shape {
    const fields: Record<string, Field> = {};
    for (const member of list) {
      if (ts.isIndexSignatureDeclaration(member)) {
        return unknown("Index signatures are not supported yet.");
      }
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) continue;
      const nameNode = member.name;
      if (!ts.isIdentifier(nameNode) && !ts.isStringLiteral(nameNode)) continue;

      let shape: Shape = primitive("function");
      if (ts.isPropertySignature(member)) {
        shape = member.type ? toShape(member.type, seen) : unknown("The field has no type.");
      }
      let optional = member.questionToken !== undefined;

      // `string | undefined` means the field may be missing.
      if (shape.kind === "union") {
        const present = shape.members.filter((m) => !(m.kind === "primitive" && m.name === "undefined"));
        if (present.length !== shape.members.length) {
          optional = true;
          shape = union(present);
        }
      }
      fields[nameNode.text] = { shape, optional, line: lineOf(member) };
    }
    return { kind: "object", fields };
  }

  function merge(shapes: Shape[]): Shape {
    const fields: Record<string, Field> = {};
    for (const shape of shapes) {
      if (shape.kind === "unknown") return shape;
      if (shape.kind !== "object") return unknown("This intersection mixes objects with other types.");
      Object.assign(fields, shape.fields);
    }
    return { kind: "object", fields };
  }

  function union(list: Shape[]): Shape {
    const flat = list.flatMap((s) => (s.kind === "union" ? s.members : [s]));
    return flat.length === 1 ? flat[0]! : { kind: "union", members: flat };
  }

  function toShape(node: ts.TypeNode, seen: Set<string>): Shape {
    switch (node.kind) {
      case ts.SyntaxKind.StringKeyword:
        return primitive("string");
      case ts.SyntaxKind.NumberKeyword:
        return primitive("number");
      case ts.SyntaxKind.BooleanKeyword:
        return primitive("boolean");
      case ts.SyntaxKind.BigIntKeyword:
        return primitive("bigint");
      case ts.SyntaxKind.UndefinedKeyword:
        return primitive("undefined");
      case ts.SyntaxKind.AnyKeyword:
        return unknown("`any` accepts anything, so it cannot be checked.");
      case ts.SyntaxKind.UnknownKeyword:
        return unknown("`unknown` accepts anything, so it cannot be checked.");
    }

    if (ts.isParenthesizedTypeNode(node)) return toShape(node.type, seen);
    if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
      return toShape(node.type, seen);
    }
    if (ts.isArrayTypeNode(node)) return { kind: "array", element: toShape(node.elementType, seen) };
    if (ts.isTypeLiteralNode(node)) return members(node.members, seen);
    if (ts.isUnionTypeNode(node)) return union(node.types.map((t) => toShape(t, seen)));
    if (ts.isIntersectionTypeNode(node)) return merge(node.types.map((t) => toShape(t, seen)));
    if (ts.isFunctionTypeNode(node)) return primitive("function");

    if (ts.isLiteralTypeNode(node)) {
      const literal = node.literal;
      if (literal.kind === ts.SyntaxKind.NullKeyword) return primitive("null");
      if (ts.isStringLiteral(literal)) {
        return { kind: "literal", base: "string", value: JSON.stringify(literal.text) };
      }
      if (literal.kind === ts.SyntaxKind.TrueKeyword) return { kind: "literal", base: "boolean", value: "true" };
      if (literal.kind === ts.SyntaxKind.FalseKeyword) return { kind: "literal", base: "boolean", value: "false" };
      return { kind: "literal", base: "number", value: literal.getText(file) };
    }

    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName.getText(file);
      const [first] = node.typeArguments ?? [];
      if ((name === "Array" || name === "ReadonlyArray") && first) {
        return { kind: "array", element: toShape(first, seen) };
      }
      if (nodes.has(name)) return declared(name, seen);
      if (name === "Date" || name === "Map" || name === "Set") return primitive(name);
      return unknown(`\`${name}\` is not defined in this snippet.`);
    }

    return unknown(`\`${node.getText(file)}\` is a kind of type that is not supported yet.`);
  }

  const declarations = new Map<string, Declaration>();
  for (const [name, node] of nodes) {
    if (ts.isEnumDeclaration(node)) continue;
    declarations.set(name, { name, shape: declared(name, new Set()), line: lineOf(node) });
  }

  return { declarations, referenced, errors: syntaxErrors(source) };
}
