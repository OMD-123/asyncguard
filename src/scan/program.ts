import { posix } from "node:path";
import ts from "typescript";
import type { Snapshot } from "./snapshot.ts";

/** True for a file that is checked. Tests are not. */
export const isSource = (file: string) =>
  /\.[cm]?tsx?$/.test(file) &&
  !/\.(test|spec)\.[cm]?tsx?$/.test(file) &&
  !/(^|\/)(__tests__|__mocks__|test|tests)\//.test(file);

/** Files already parsed. Versions of the same code share them, so each is parsed and held once. */
export type Parsed = Map<string, ts.SourceFile>;

/**
 * Builds a TypeScript program from a snapshot. Files of the repository come from the snapshot and
 * installed packages come from disk, so an old commit can be read without checking it out.
 */
export function loadProgram(
  root: string,
  snapshot: Snapshot,
  prefix: string,
  /** Which files outside the snapshot may be read from disk. A server narrows this for code it does not trust. */
  mayRead: (path: string) => boolean = () => true,
  parsed: Parsed = new Map(),
) {
  const base = `${root}/`;
  const files = new Map([...snapshot].map(([file, text]) => [base + file, text]));

  const directories = new Set([root]);
  for (const file of files.keys()) {
    for (let dir = posix.dirname(file); dir.length > root.length && !directories.has(dir); dir = posix.dirname(dir)) {
      directories.add(dir);
    }
  }

  const inRepository = (path: string) => path.startsWith(base) && !path.includes("/node_modules/");
  const fileExists = (path: string) =>
    inRepository(path) ? files.has(path) : mayRead(path) && ts.sys.fileExists(path);
  const readFile = (path: string) =>
    inRepository(path) ? files.get(path) : mayRead(path) ? ts.sys.readFile(path) : undefined;

  const config = [`${base}${prefix}tsconfig.json`, `${base}tsconfig.json`].find((path) => files.has(path));
  let options: ts.CompilerOptions = {};
  if (config) {
    const json = ts.parseConfigFileTextToJson(config, files.get(config)!).config ?? {};
    const parser: ts.ParseConfigHost = {
      useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
      readDirectory: () => [],
      fileExists,
      readFile,
    };
    options = ts.parseJsonConfigFileContent(json, parser, posix.dirname(config), undefined, config).options;
  }

  const esModules =
    options.module === undefined ||
    (options.module >= ts.ModuleKind.ES2015 && options.module <= ts.ModuleKind.ESNext);
  options = {
    ...options,
    module: options.module ?? ts.ModuleKind.ESNext,
    moduleResolution: options.moduleResolution ?? (esModules ? ts.ModuleResolutionKind.Bundler : undefined),
    target: ts.ScriptTarget.ES2022,
    lib: undefined,
    types: [],
    // Without null checks, an optional field looks the same as a required one.
    strict: true,
    strictNullChecks: true,
    noEmit: true,
    skipLibCheck: true,
    incremental: false,
    composite: false,
  };

  const host = ts.createCompilerHost(options, true);
  host.getCurrentDirectory = () => root;
  host.fileExists = fileExists;
  host.readFile = readFile;
  host.directoryExists = (dir) =>
    dir.includes("/node_modules") || !`${dir}/`.startsWith(base)
      ? mayRead(dir) && ts.sys.directoryExists(dir)
      : directories.has(dir.replace(/\/$/, ""));
  // What a parsed file depends on, apart from its text.
  const settings = JSON.stringify(options);
  host.getSourceFile = (fileName, version) => {
    const text = readFile(fileName);
    if (text === undefined) return undefined;
    const key = `${fileName}\n${JSON.stringify(version)}\n${settings}`;
    const kept = parsed.get(key);
    if (kept?.text === text) return kept;
    const source = ts.createSourceFile(fileName, text, version, true);
    parsed.set(key, source);
    return source;
  };

  const rootNames = [...snapshot.keys()]
    .filter((file) => file.startsWith(prefix) && isSource(file))
    .map((file) => base + file);
  const program = ts.createProgram(rootNames, options, host);
  const sources = rootNames.flatMap((name) => program.getSourceFile(name) ?? []);

  return { program, sources };
}
