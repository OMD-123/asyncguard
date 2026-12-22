import ts from "typescript";
import type { Shape } from "../core/types.ts";
import { shapeOf } from "./shape.ts";

export interface Producer {
  queue: string;
  /** The job name, or "*" when it is only known at run time. */
  job: string;
  data: Shape;
  location: string;
}

export interface Worker {
  queue: string;
  data?: Shape;
  /** Job names the processor has a `case` for. Undefined when it handles every name. */
  handles?: Set<string>;
  location: string;
}

export interface Usage {
  producers: Producer[];
  workers: Worker[];
  /** Code that uses a queue but could not be read. */
  gaps: string[];
}

interface QueueInfo {
  name?: string;
  data?: Shape;
}

const BULLMQ = new Set(["bullmq", "@taskforcesh/bullmq-pro"]);

export function findUsage(checker: ts.TypeChecker, sources: ts.SourceFile[], root: string): Usage {
  const usage: Usage = { producers: [], workers: [], gaps: [] };
  const queues = new Map<ts.Symbol, QueueInfo>();
  const declaredData = new Map<string, Shape>();

  const file = (node: ts.Node) => node.getSourceFile().fileName.slice(root.length + 1);
  const location = (node: ts.Node) =>
    `${file(node)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const gap = (node: ts.Node, text: string) => {
    const message = `${file(node)}: ${text}`;
    if (!usage.gaps.includes(message)) usage.gaps.push(message);
  };

  /** The BullMQ export that a name refers to, such as "Queue". */
  function fromBullmq(node: ts.Node): string | undefined {
    const bullmq = (specifier: ts.Expression) => ts.isStringLiteral(specifier) && BULLMQ.has(specifier.text);

    if (ts.isIdentifier(node)) {
      const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
      if (declaration && ts.isImportSpecifier(declaration)) {
        const statement = declaration.parent.parent.parent;
        if (bullmq(statement.moduleSpecifier)) return (declaration.propertyName ?? declaration.name).text;
      }
      return undefined;
    }

    // `bullmq.Queue` after `import * as bullmq from "bullmq"`
    const [left, right] = ts.isPropertyAccessExpression(node)
      ? [node.expression, node.name]
      : ts.isQualifiedName(node)
        ? [node.left, node.right]
        : [];
    if (!left || !right || !ts.isIdentifier(left)) return undefined;
    const declaration = checker.getSymbolAtLocation(left)?.declarations?.[0];
    return declaration && ts.isNamespaceImport(declaration) && bullmq(declaration.parent.parent.moduleSpecifier)
      ? right.text
      : undefined;
  }

  /** The symbol a name stands for, following imports and `{ shorthand }` properties. */
  function symbolOf(node: ts.Node): ts.Symbol | undefined {
    let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
    const declaration = symbol?.declarations?.[0];
    if (declaration && ts.isShorthandPropertyAssignment(declaration)) {
      symbol = checker.getShorthandAssignmentValueSymbol(declaration);
    }
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol;
  }

  function textOf(node: ts.Expression | undefined): string | undefined {
    if (!node) return undefined;
    if (ts.isStringLiteralLike(node)) return node.text;
    const type = checker.getTypeAtLocation(node);
    if (type.isStringLiteral()) return type.value;

    const declaration = symbolOf(node)?.valueDeclaration;
    return declaration &&
      (ts.isPropertyAssignment(declaration) || ts.isVariableDeclaration(declaration)) &&
      declaration.initializer &&
      ts.isStringLiteralLike(declaration.initializer)
      ? declaration.initializer.text
      : undefined;
  }

  function typeShape(node: ts.TypeNode | undefined): Shape | undefined {
    if (!node) return undefined;
    // `Queue<Job<Data>>` means the same as `Queue<Data>`.
    if (ts.isTypeReferenceNode(node) && fromBullmq(node.typeName) === "Job") return typeShape(node.typeArguments?.[0]);
    return shapeOf(checker.getTypeFromTypeNode(node), checker, node);
  }

  const isNew = (node: ts.Node, name: string): node is ts.NewExpression =>
    ts.isNewExpression(node) && fromBullmq(node.expression) === name;

  const queueInfo = (node: ts.NewExpression): QueueInfo => ({
    name: textOf(node.arguments?.[0]),
    data: typeShape(node.typeArguments?.[0]),
  });

  /** Remembers which variable or property holds a new queue. */
  function bind(node: ts.NewExpression, info: QueueInfo) {
    let current: ts.Node = node;
    for (;;) {
      const parent: ts.Node = current.parent;
      const wraps =
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent) ||
        ts.isConditionalExpression(parent) ||
        (ts.isBinaryExpression(parent) && !isAssignment(parent));
      if (!wraps) break;
      current = parent;
    }

    const parent = current.parent;
    let symbol: ts.Symbol | undefined;
    if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertyAssignment(parent)) {
      symbol = checker.getSymbolAtLocation(parent.name);
    } else if (ts.isBinaryExpression(parent) && isAssignment(parent)) {
      symbol = symbolOf(parent.left);
    } else if (ts.isExportAssignment(parent)) {
      symbol = checker.getSymbolAtLocation(node.getSourceFile())?.exports?.get(ts.InternalSymbolName.Default);
    }
    if (symbol) queues.set(symbol, info);
  }

  const isAssignment = (node: ts.BinaryExpression) =>
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

  /** True for a receiver that is a Queue whose creation could not be followed. */
  function looksLikeQueue(receiver: ts.Expression): boolean {
    const declaration = symbolOf(receiver)?.valueDeclaration;
    if (
      declaration &&
      (ts.isParameter(declaration) || ts.isPropertyDeclaration(declaration) || ts.isVariableDeclaration(declaration)) &&
      declaration.type &&
      ts.isTypeReferenceNode(declaration.type) &&
      fromBullmq(declaration.type.typeName) === "Queue"
    ) {
      return true;
    }
    const type = checker.getTypeAtLocation(receiver).getSymbol();
    return (
      type?.getName() === "Queue" &&
      !!type.declarations?.some((d) => d.getSourceFile().fileName.includes("/node_modules/bullmq"))
    );
  }

  function produce(queue: QueueInfo, call: ts.CallExpression, name?: ts.Expression, data?: ts.Expression) {
    const job = textOf(name);
    if (job === undefined) gap(call, `a job name on queue "${queue.name}" is built at run time.`);

    // A declared object type is the contract. Otherwise read the value that is passed.
    let shape: Shape = { kind: "object", fields: {} };
    if (queue.data?.kind === "object") shape = queue.data;
    else if (data) shape = shapeOf(checker.getTypeAtLocation(data), checker, data);

    usage.producers.push({ queue: queue.name!, job: job ?? "*", data: shape, location: location(call) });
  }

  function readAdd(call: ts.CallExpression) {
    if (!ts.isPropertyAccessExpression(call.expression)) return;
    const method = call.expression.name.text;
    if (method !== "add" && method !== "addBulk") return;

    const receiver = call.expression.expression;
    const symbol = isNew(receiver, "Queue") ? undefined : symbolOf(receiver);
    const queue = isNew(receiver, "Queue") ? queueInfo(receiver) : symbol && queues.get(symbol);
    if (!queue) {
      if (looksLikeQueue(receiver)) {
        gap(call, `\`${receiver.getText()}.${method}\` uses a queue whose name cannot be read.`);
      }
      return;
    }
    if (queue.name === undefined) return gap(call, "a queue name is built at run time.");

    if (method === "add") return produce(queue, call, call.arguments[0], call.arguments[1]);

    const [list] = call.arguments;
    if (!list || !ts.isArrayLiteralExpression(list)) {
      return gap(call, `\`addBulk\` on queue "${queue.name}" gets a computed list, which is not read yet.`);
    }
    for (const item of list.elements) {
      const value = (name: string): ts.Expression | undefined => {
        if (!ts.isObjectLiteralExpression(item)) return undefined;
        for (const property of item.properties) {
          if (property.name?.getText() !== name) continue;
          if (ts.isPropertyAssignment(property)) return property.initializer;
          if (ts.isShorthandPropertyAssignment(property)) return property.name;
        }
        return undefined;
      };
      if (value("name")) produce(queue, call, value("name"), value("data"));
      else gap(call, `an item of \`addBulk\` on queue "${queue.name}" is not written out, so it is not read.`);
    }
  }

  function processorOf(node: ts.Expression | undefined): ts.SignatureDeclaration | undefined {
    if (!node) return undefined;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "bind"
    ) {
      return processorOf(node.expression.expression);
    }
    const declaration = symbolOf(node)?.valueDeclaration;
    if (!declaration) return undefined;
    if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) return declaration;
    return (ts.isVariableDeclaration(declaration) ||
      ts.isPropertyDeclaration(declaration) ||
      ts.isPropertyAssignment(declaration)) &&
      declaration.initializer
      ? processorOf(declaration.initializer)
      : undefined;
  }

  /** The job names a `switch (job.name)` accepts, or undefined when every name is accepted. */
  function handledNames(processor: ts.SignatureDeclaration): Set<string> | undefined {
    const [parameter] = processor.parameters;
    const body = (processor as ts.FunctionLikeDeclaration).body;
    if (!parameter || !body) return undefined;

    const binding = ts.isObjectBindingPattern(parameter.name)
      ? parameter.name.elements.find((e) => (e.propertyName ?? e.name).getText() === "name")
      : undefined;
    const isJobName = (e: ts.Expression) =>
      (ts.isPropertyAccessExpression(e) && e.name.text === "name" && e.expression.getText() === parameter.name.getText()) ||
      (ts.isIdentifier(e) && binding?.name.getText() === e.text);

    const names = new Set<string>();
    let dispatches = false;
    let acceptsAll = false;
    const throws = (statement: ts.Statement): boolean =>
      ts.isThrowStatement(statement) || (ts.isBlock(statement) && statement.statements.some(throws));

    const visit = (node: ts.Node) => {
      if (ts.isSwitchStatement(node) && isJobName(node.expression)) {
        dispatches = true;
        for (const clause of node.caseBlock.clauses) {
          if (ts.isDefaultClause(clause)) {
            // A default that throws is how unknown names are rejected.
            if (!clause.statements.some(throws)) acceptsAll = true;
            continue;
          }
          const name = textOf(clause.expression);
          if (name === undefined) acceptsAll = true;
          else names.add(name);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    return dispatches && !acceptsAll ? names : undefined;
  }

  function readWorker(node: ts.NewExpression) {
    const [queueName, handler] = node.arguments ?? [];
    const queue = textOf(queueName);
    if (queue === undefined) return gap(node, "a worker's queue name is built at run time.");

    const processor = processorOf(handler);
    if (!processor) gap(node, `the processor of queue "${queue}" is not a function that can be read here.`);

    // `new Worker<Data>` first, then `(job: Job<Data>)`.
    let annotation = node.typeArguments?.[0];
    const type = processor?.parameters[0]?.type;
    if (!annotation && type && ts.isTypeReferenceNode(type) && fromBullmq(type.typeName) === "Job") {
      annotation = type.typeArguments?.[0];
    }

    usage.workers.push({
      queue,
      data: typeShape(annotation),
      handles: processor && handledNames(processor),
      location: location(node),
    });
  }

  const walk = (visit: (node: ts.Node) => void) => {
    const recurse = (node: ts.Node) => {
      visit(node);
      ts.forEachChild(node, recurse);
    };
    for (const source of sources) recurse(source);
  };

  // Queues first, because a file may use a queue that a later file creates.
  walk((node) => {
    if (!isNew(node, "Queue")) return;
    const info = queueInfo(node);
    bind(node, info);
    if (info.name !== undefined && info.data) declaredData.set(info.name, info.data);
  });
  walk((node) => {
    if (ts.isCallExpression(node)) readAdd(node);
    else if (isNew(node, "Worker")) readWorker(node);
  });

  // A worker without its own type falls back to the type declared on the queue.
  for (const worker of usage.workers) worker.data ??= declaredData.get(worker.queue);

  return usage;
}
