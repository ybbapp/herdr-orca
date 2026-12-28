import { parseMdx } from "./mdx-parser.js";

const inlineCode = value => {
  const fence = "`".repeat(1 + Math.max(0, ...Array.from(value.matchAll(/`+/g), m => m[0].length)));
  return fence + " " + value + " " + fence;
};

// Render the document, never import or evaluate modules from a clicked file.
export function previewMdx(source) {
  const text = source.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, "");
  const root = parseMdx(text);
  const constants = new Map();
  for (const node of root.children) {
    if (node.type !== "mdxjsEsm") continue;
    for (const stmt of node.data.estree.body) {
      const decl = stmt.declaration;
      if (decl?.kind !== "const") continue;
      for (const item of decl.declarations) {
        if (item.id.type === "Identifier" && item.init?.type === "Literal")
          constants.set(item.id.name, String(item.init.value));
      }
    }
  }

  // Keep original Markdown between MDX nodes, including code fences and lists.
  function render(node) {
    const { start, end } = node.position;
    const raw = () => text.slice(start.offset, end.offset);
    if (node.type === "mdxjsEsm") return "";
    if (node.type === "mdxTextExpression" || node.type === "mdxFlowExpression") {
      const expression = node.value.trim();
      if (!node.data?.estree?.body.length) return "";
      const expr = node.data.estree.body[0].expression;
      if (expr?.type === "Literal") return String(expr.value);
      return constants.get(expression) ?? inlineCode(raw());
    }
    const jsx = node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement";
    if (!node.children) return raw();
    let pos = jsx ? node.children[0]?.position.start.offset : start.offset;
    let body = "";
    for (const child of node.children) {
      body += text.slice(pos, child.position.start.offset) + render(child);
      pos = child.position.end.offset;
    }
    if (!jsx) return body + text.slice(pos, end.offset);
    const name = node.name;
    if (!name) return body;
    const attr = key => {
      const value = node.attributes.find(a => a.name === key)?.value;
      if (typeof value === "string") return value;
      const expr = value?.data?.estree?.body[0]?.expression;
      return expr?.type === "Literal" ? String(expr.value) : constants.get(expr?.name);
    };
    const title = attr("title") || attr("label") || attr("name");
    if (name === "br") return "  \n";
    if (name === "hr") return "\n\n---\n\n";
    if (/^h[1-6]$/.test(name)) return "#".repeat(Number(name[1])) + " " + body;
    if (name === "strong" || name === "b") return "**" + body + "**";
    if (name === "em" || name === "i") return "*" + body + "*";
    if (name === "code") return inlineCode(body);
    if (name === "a" && attr("href")) return "[" + body + "](<" + attr("href") + ">)";
    if (name === "img") return attr("alt") || inlineCode(attr("src") || name);
    if (/^[a-z]/.test(name) && body) return body;
    const label = title || attr("type") || name;
    if (node.type === "mdxJsxTextElement") return body || inlineCode(label);
    if (/^(Note|Tip|Warning|Info|Callout|Alert|Caution)$/i.test(name))
      return "> **" + label + "**" + (body ? "\n> " + body.replace(/\n/g, "\n> ") : "");
    return "**" + label + "**" + (body ? "\n\n" + body : "");
  }
  return render(root);
}
