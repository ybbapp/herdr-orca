# Herdr MDX 3

Open an .mdx or .mdx3 file in files-open-with. Static preview works offline.
For a trusted file, choose **Run React ↗** to execute a snapshot in the default
macOS browser. The button is hidden for files truncated by the viewer.
A private HTML file under /tmp is removed after 60 seconds. Use the button
again to refresh. The browser page uses an iframe with allow-scripts only.
Treat all code in the document and its dependencies as executable. Do not
run untrusted or confidential documents. This is not a network isolation tool.

The import map lives in mods/files-open-with/react-preview.js. Add a bare
package name and its exact esm.sh ESM bundle URL to imports. Bundle transitive
dependencies and externalize React to share the same instance. The CSP
script URL list is derived from the map. No project-relative files, arbitrary
remote imports, or server APIs are provided. JSX components must be defined
in the document or imported from the map.

To rebuild the offline parser, run npm ci and node build.js here.
To test the interactive viewer, run FIREFOX=/path/to/playwright/firefox node
browser.check.mjs with a Playwright Firefox binary and access to esm.sh.
