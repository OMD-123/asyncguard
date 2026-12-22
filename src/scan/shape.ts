import ts from "typescript";
import type { Field, Shape } from "../core/types.ts";

export const unknown = (reason: string): Shape => ({ kind: "unknown", reason });
const primitive = (name: string): Shape => ({ kind: "primitive", name });

/** A text form that is equal for two shapes exactly when they accept the same data. */
export function shapeKey(shape: Shape): string {
  switch (shape.kind) {
    case "primitive":
      return shape.name;
    case "literal":
      return shape.value;
    case "array":
      return `[${shapeKey(shape.element)}]`;
    case "union":
      return shape.members.map(shapeKey).sort().join("|");
    case "unknown":
      return `?${shape.reason}`;
    case "object":
      return `{${Object.entries(shape.fields)
        .map(([name, f]) => `${name}${f.optional ? "?" : ""}:${shapeKey(f.shape)}`)
        .sort()
        .join(",")}}`;
  }
}

function unionOf(shapes: Shape[]): Shape {
  let members = shapes.flatMap((s) => (s.kind === "union" ? s.members : [s]));
  members = [...new Map(members.map((m) => [shapeKey(m), m])).values()];

  // The checker spells `boolean` as `true | false`.
  const isBoolean = (m: Shape) => m.kind === "literal" && m.base === "boolean";
  if (members.filter(isBoolean).length === 2) {
    members = [...members.filter((m) => !isBoolean(m)), primitive("boolean")];
  }
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

/** Turns a type from the TypeScript checker into a comparable shape. */
export function shapeOf(type: ts.Type, checker: ts.TypeChecker, at: ts.Node, stack = new Set<ts.Type>()): Shape {
  const F = ts.TypeFlags;
  const flags = type.flags;

  if (flags & (F.Any | F.Unknown)) {
    return unknown("The type is `any` or `unknown`, or its import could not be resolved.");
  }
  if (flags & F.Boolean) return primitive("boolean");
  if (flags & F.String) return primitive("string");
  if (flags & F.Number) return primitive("number");
  if (flags & (F.BigInt | F.BigIntLiteral)) return primitive("bigint");
  if (flags & F.Null) return primitive("null");
  if (flags & (F.Undefined | F.Void)) return primitive("undefined");
  if (type.isStringLiteral()) return { kind: "literal", base: "string", value: JSON.stringify(type.value) };
  if (type.isNumberLiteral()) return { kind: "literal", base: "number", value: String(type.value) };
  if (flags & F.BooleanLiteral) return { kind: "literal", base: "boolean", value: checker.typeToString(type) };

  if (type.isUnion()) return unionOf(type.types.map((t) => shapeOf(t, checker, at, stack)));

  if (type.isIntersection()) {
    // Branded types such as `string & { __id: true }` are plain strings at run time.
    const base = type.types.find((t) => t.flags & (F.StringLike | F.NumberLike | F.BooleanLike));
    if (base) return shapeOf(base, checker, at, stack);
  }

  if (flags & (F.Object | F.Intersection)) return objectShape(type, checker, at, stack);

  return unknown(`\`${checker.typeToString(type)}\` is a kind of type that is not supported yet.`);
}

function objectShape(type: ts.Type, checker: ts.TypeChecker, at: ts.Node, stack: Set<ts.Type>): Shape {
  const symbol = type.getSymbol();
  const name = symbol?.getName();
  const builtIn = symbol?.declarations?.some((d) => /\/lib\.[^/]*\.d\.ts$/.test(d.getSourceFile().fileName));
  if (builtIn && (name === "Date" || name === "Map" || name === "Set")) return primitive(name);

  if (checker.isArrayType(type)) {
    const [element] = checker.getTypeArguments(type as ts.TypeReference);
    return { kind: "array", element: shapeOf(element!, checker, at, stack) };
  }
  if (checker.isTupleType(type)) return unknown("Tuples are not supported yet.");
  if (type.getCallSignatures().length > 0) return primitive("function");
  if (checker.getIndexInfosOfType(type).length > 0) {
    return unknown("Index signatures and `Record` types are not supported yet.");
  }
  if (stack.has(type)) return unknown("The type refers to itself, which is not supported yet.");
  if (stack.size >= 8) return unknown("The type is nested too deeply to check.");

  const next = new Set(stack).add(type);
  const fields: Record<string, Field> = {};

  for (const property of checker.getPropertiesOfType(type)) {
    const key = property.getName();
    if (key.startsWith("__@")) continue; // symbol keys do not survive JSON
    let shape = shapeOf(checker.getTypeOfSymbolAtLocation(property, at), checker, at, next);
    let optional = (property.flags & ts.SymbolFlags.Optional) !== 0;

    if (shape.kind === "union") {
      const present = shape.members.filter((m) => !(m.kind === "primitive" && m.name === "undefined"));
      if (present.length !== shape.members.length) {
        optional = true;
        shape = unionOf(present);
      }
    }
    fields[key] = { shape, optional, line: 0 };
  }
  return { kind: "object", fields };
}

type ObjectShape = Extract<Shape, { kind: "object" }>;

const allObjects = (shapes: Shape[]): shapes is ObjectShape[] => shapes.every((s) => s.kind === "object");

const fieldNames = (shapes: ObjectShape[]) => new Set(shapes.flatMap((s) => Object.keys(s.fields)));

/** What a worker may receive when several places send the same job. */
export function combine(shapes: Shape[]): Shape {
  const [first] = shapes;
  if (!first) return { kind: "object", fields: {} };
  if (shapes.every((s) => shapeKey(s) === shapeKey(first))) return first;
  const unreadable = shapes.find((s) => s.kind === "unknown");
  if (unreadable) return unreadable;

  if (allObjects(shapes)) {
    const fields: Record<string, Field> = {};
    for (const name of fieldNames(shapes)) {
      const present = shapes.flatMap((s) => s.fields[name] ?? []);
      fields[name] = {
        shape: combine(present.map((f) => f.shape)),
        optional: present.length < shapes.length || present.some((f) => f.optional),
        line: 0,
      };
    }
    return { kind: "object", fields };
  }
  return unionOf(shapes);
}

/** What a job must satisfy when several workers listen on one queue. */
export function strictest(shapes: Shape[]): Shape {
  const [first] = shapes;
  if (!first) return { kind: "object", fields: {} };
  if (shapes.every((s) => shapeKey(s) === shapeKey(first))) return first;

  if (allObjects(shapes)) {
    const fields: Record<string, Field> = {};
    for (const name of fieldNames(shapes)) {
      const present = shapes.flatMap((s) => s.fields[name] ?? []);
      fields[name] = {
        shape: strictest(present.map((f) => f.shape)),
        optional: present.every((f) => f.optional),
        line: 0,
      };
    }
    return { kind: "object", fields };
  }
  return unknown("Workers on the same queue expect different types.");
}
