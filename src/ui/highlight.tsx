import ts from "typescript";

const K = ts.SyntaxKind;

const primitives = new Set([
  K.StringKeyword,
  K.NumberKeyword,
  K.BooleanKeyword,
  K.BigIntKeyword,
  K.AnyKeyword,
  K.UnknownKeyword,
  K.UndefinedKeyword,
  K.NullKeyword,
  K.NeverKeyword,
  K.VoidKeyword,
  K.TrueKeyword,
  K.FalseKeyword,
]);

function tokens(source: string) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
  const out: { kind: ts.SyntaxKind; text: string }[] = [];
  let read = 0;
  for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
    const text = scanner.getTokenText();
    if (!text) break;
    out.push({ kind, text });
    read += text.length;
  }
  // Never lose text, whatever the scanner makes of half-typed code.
  if (read < source.length) out.push({ kind: K.Unknown, text: source.slice(read) });
  return out;
}

/** Colours TypeScript the way an editor would. */
export function highlight(source: string) {
  const list = tokens(source);
  return list.map(({ kind, text }, i) => {
    let name = "";
    const isWord = kind === K.Identifier || (kind >= K.FirstKeyword && kind <= K.LastKeyword);
    if (kind === K.SingleLineCommentTrivia || kind === K.MultiLineCommentTrivia) name = "com";
    else if (kind === K.StringLiteral || kind === K.NoSubstitutionTemplateLiteral) name = "str";
    else if (kind === K.NumericLiteral || kind === K.BigIntLiteral) name = "num";
    else if (isWord) {
      const next = list.slice(i + 1).find((t) => t.kind !== K.WhitespaceTrivia);
      if (next?.kind === K.ColonToken || next?.kind === K.QuestionToken) name = "prop";
      else if (primitives.has(kind)) name = "prim";
      else if (kind !== K.Identifier) name = "key";
      else if (/^[A-Z]/.test(text)) name = "type";
    } else if (kind >= K.FirstPunctuation && kind <= K.LastPunctuation) name = "punc";

    return name ? (
      <span key={i} className={`t-${name}`}>
        {text}
      </span>
    ) : (
      text
    );
  });
}
