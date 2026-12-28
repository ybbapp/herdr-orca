// Direct ESM bundles only. The same allowlist drives import resolution and CSP.
export const imports = {
  "@mdx-js/mdx": "https://esm.sh/@mdx-js/mdx@3.1.0/es2022/mdx.bundle.mjs",
  react: "https://esm.sh/react@19.2.3/es2022/react.mjs",
  "react/jsx-runtime": "https://esm.sh/react@19.2.3/X-ZXJlYWN0/es2022/jsx-runtime.mjs",
  "react-dom/client": "https://esm.sh/react-dom@19.2.3/X-ZXJlYWN0/es2022/client.bundle.mjs",
  "lucide-react": "https://esm.sh/lucide-react@0.468.0/X-ZXJlYWN0/es2022/lucide-react.bundle.mjs",
};

const escape = s => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const json = x => JSON.stringify(x).replace(/</g, "\\u003c");

export function previewPage(source, nonce) {
  source = source.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, "");
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; " +
    "style-src 'unsafe-inline'; img-src data: blob:; script-src 'nonce-" + nonce + "' blob: " +
    Object.values(imports).join(" ");
  const frame = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<style>
:root{color-scheme:light dark;font:16px/1.65 system-ui}
body{max-width:850px;padding:24px 6vw 80px;margin:auto;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.25}pre,blockquote{background:#8882;padding:1em;border-radius:8px;overflow:auto}
button,input,select{font:inherit;padding:.25em .8em}button{cursor:pointer}img{max-width:100%}
#status{white-space:pre-wrap}
</style>
<script type="importmap" nonce="${nonce}">${json({imports})}</script>
<div id="status">Loading MDX 3 · React…</div><main></main>
<script type="module" nonce="${nonce}">
const status = document.querySelector("#status");
const fail = err => status.textContent = "MDX 3 · " + (err?.message || err);
const timer = setTimeout(() => fail("CDN timeout. Static preview is available in Herdr."), 15000);
addEventListener("error", e => fail(e.error || e.message));
addEventListener("unhandledrejection", e => fail(e.reason));
try {
  const [{compile}, React, {createRoot}] = await Promise.all([
    import("@mdx-js/mdx"), import("react"), import("react-dom/client")
  ]);
  const allowed = new Set(${json(Object.keys(imports))});
  function checkImports() {
    return tree => {
      const stack = [tree];
      while (stack.length) {
        const node = stack.pop();
        if (node.type === "ImportExpression" && node.source.type !== "Literal")
          throw Error("Dynamic imports must use a literal package name");
        for (const child of Object.values(node)) {
          if (Array.isArray(child)) {
            for (const item of child) if (item?.type) stack.push(item);
          } else if (child?.type) stack.push(child);
        }
        if (["ImportDeclaration","ExportNamedDeclaration","ExportAllDeclaration","ImportExpression"].includes(node.type) && node.source && !allowed.has(node.source.value))
          throw Error("Import not allowed: " + node.source.value);
      }
    };
  }
  const js = await compile(${json(source)}, {recmaPlugins:[checkImports]});
  const url = URL.createObjectURL(new Blob([String(js)], {type:"text/javascript"}));
  const {default:Content} = await import(url);
  URL.revokeObjectURL(url);
  status.textContent = "";
  createRoot(document.querySelector("main"), {onUncaughtError:fail}).render(React.createElement(Content));
} catch (err) { fail(err); }
finally { clearTimeout(timer); }
</script>`;
  return `<!doctype html><meta charset="utf-8"><title>Herdr · MDX 3</title>
<iframe title="MDX preview" sandbox="allow-scripts" referrerpolicy="no-referrer"
style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="${escape(frame)}"></iframe>`;
}
