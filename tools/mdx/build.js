import {build} from "esbuild"
import fs from "node:fs"
const outfile = "../../mods/files-open-with/mdx-parser.js"
const {metafile} = await build({entryPoints:["parser.js"],bundle:true,format:"esm",platform:"neutral",mainFields:["module","main"],minify:true,outfile,metafile:true})
const packages = new Set(Object.keys(metafile.outputs[outfile].inputs).map(f=>f.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean))
let notices = ""
for (const dir of [...packages].sort()) {
  const license = fs.readdirSync(dir).find(f=>/^licen[sc]e(\.md|\.txt)?$/i.test(f))
  if (!license) throw Error(dir)
  notices += dir+"\n"+fs.readFileSync(dir+"/"+license,"utf8")+"\n\n"
}
fs.writeFileSync(outfile+".LICENSE.txt", notices.trimEnd()+"\n")
