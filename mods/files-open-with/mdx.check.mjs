import assert from "node:assert/strict";
import {previewMdx} from "./mdx.js";
const text = previewMdx(`---
title: Doc
---
import Button from './Button'

export const tag = "v3"

# Hello {tag}

<Note title="Read first">

- **Hello** <Badge>MDX</Badge>
- <Button label="Open" />

</Note>

{globalThis.unsafe = true}

{/* hidden */}
`);
assert.match(text, /# Hello v3/);
assert.match(text, /> \*\*Read first\*\*/);
assert.match(text, /Hello\*\* MDX/);
assert.match(text, /Open/);
assert.doesNotMatch(text, /import Button|export const|hidden|title: Doc/);
assert.equal(globalThis.unsafe, undefined);
const fenced = "```jsx\n<Tag>{x}</Tag>\n```";
assert.equal(previewMdx(fenced), fenced);
assert.throws(() => previewMdx("<Broken>"));
console.log("MDX preview checks passed");
