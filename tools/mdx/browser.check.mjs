import { firefox } from "playwright-core";
import { previewPage } from "../../mods/files-open-with/react-preview.js";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const dir=await mkdtemp(tmpdir()+"/herdr-preview-");
const browser=await firefox.launch({executablePath:process.env.FIREFOX});
try {
  const page=await browser.newPage();
  page.on("console", m=>console.log(m.text().slice(0,200)));
  page.on("pageerror", e=>console.log(e.message));
  async function open(source) {
    const file=dir+"/preview.html";
    await writeFile(file,previewPage(source,"abcdeABC12345678"));
    await page.goto(pathToFileURL(file).href);
    const frame=page.frames()[1];
    await frame.waitForFunction(()=>!document.querySelector("#status").textContent.startsWith("Loading"),null,{timeout:20000});
    console.log((await frame.locator("body").innerText()).slice(0,250));
    return frame;
  }
  const frame=await open(`import {useState} from 'react'
import {Star} from 'lucide-react'

export function Counter() {
  const [n,set] = useState(0)
  return <button onClick={()=>set(n+1)}><Star />Clicks {n}</button>
}

# Test

<Counter />`);
  await frame.locator("button").click({timeout:2500});
  assert.equal(await frame.locator("button").innerText(),"Clicks 1");
  const blocked=await open("import Evil from 'https://esm.sh/other'\n\n<Evil />");
  assert.match(await blocked.locator("#status").innerText(),/Import not allowed/);
  const dynamic = await open("{import('https://esm.sh/other')}");
  assert.match(await dynamic.locator("#status").innerText(),/Import not allowed/);
  await page.route("https://esm.sh/**", r => r.abort());
  const offline = await open("# Offline");
  assert.match(await offline.locator("#status").innerText(),/MDX 3 ·/);
} finally {
  await browser.close();
  await rm(dir,{recursive:true});
}
