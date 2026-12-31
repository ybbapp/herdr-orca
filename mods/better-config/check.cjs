const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const modelUrl = pathToFileURL(path.join(__dirname, "model.js")).href;
  const {
    fieldsOf,
    getPath,
    problemWith,
    parseInput,
    showValue,
    isChanged,
    changedValues,
    lostValues,
    editManifest,
    modTitle,
    modUse,
    installedRows,
    filterInstalled,
  } = await import(modelUrl);

  // --- modUse ---
  const orcaLayout = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../layouts/orca.json"), "utf8"),
  );
  // Direct layout block, terminal_menu, and link_handlers
  assert.equal(modUse("better-sidebar", orcaLayout, null), "layout");
  assert.equal(modUse("my-menu", orcaLayout, null), "layout");
  assert.equal(modUse("remote-file", orcaLayout, null), "layout");
  assert.equal(modUse("files-open-with", orcaLayout, null), "layout");
  // Toast reference
  assert.equal(modUse("my-toast", { toast: "my-toast" }, null), "layout");
  // Cross-mod dialog references (host is present in orcaLayout)
  assert.equal(modUse("better-config", orcaLayout, null), "mod");
  assert.equal(modUse("project-settings", orcaLayout, null), "mod");
  assert.equal(modUse("automations", orcaLayout, null), "mod");
  assert.equal(modUse("new-worktree", orcaLayout, null), "mod");
  // Host NOT in layout => null
  const minimalLayout = { id: "root", children: [] };
  assert.equal(modUse("better-config", minimalLayout, null), null);
  assert.equal(modUse("project-settings", minimalLayout, null), null);
  // extraRefs override
  assert.equal(modUse("custom-dialog", minimalLayout, null, ["custom-dialog"]), "mod");
  assert.equal(modUse("custom-dialog", minimalLayout, null, new Set(["custom-dialog"])), "mod");
  // Key bindings
  assert.equal(modUse("quick-open", minimalLayout, { "cmd-p": "mod.open:quick-open" }), "key");
  assert.equal(modUse("quick-open", minimalLayout, { "cmd-p": "quick-open.toggle" }), "key");
  assert.equal(
    modUse("quick-open", minimalLayout, { "cmd-p": { command: "mod.open", args: { name: "quick-open" } } }),
    "key",
  );
  // Genuinely unused
  assert.equal(modUse("unused-mod", orcaLayout, null), null);

  // --- Schema parsing (synthetic + real manifests) ---
  const sampleSchema = {
    properties: {
      settings: {
        type: "object",
        properties: {
          enabled: { title: "Enabled", type: "boolean", default: true },
          retries: { title: "Retries", type: "number", default: 3, minimum: 1, maximum: 10, "x-step": 1 },
          mode: {
            title: "Mode",
            enum: ["fast", "safe"],
            default: "fast",
            "x-labels": { fast: "Fast", safe: "Safe" },
          },
          timeout: { title: "Timeout", format: "duration", default: "10s" },
          limit: { title: "Limit", format: "size", default: "2MB" },
          prompt: { title: "Prompt", type: "string", default: "Hello", "x-multiline": true },
          tags: { title: "Tags", type: "array", default: ["a"] },
        },
      },
    },
  };
  const sampleFields = fieldsOf(sampleSchema, { retries: 5, extra_flag: true });
  const byKey = Object.fromEntries(sampleFields.map((f) => [f.key, f]));
  assert.equal(byKey.enabled.type, "boolean");
  assert.equal(byKey.retries.type, "number");
  assert.equal(byKey.retries.min, 1);
  assert.equal(byKey.retries.max, 10);
  assert.equal(byKey.mode.type, "choice");
  assert.deepEqual(byKey.mode.choices, { fast: "Fast", safe: "Safe" });
  assert.equal(byKey.timeout.type, "duration");
  assert.equal(byKey.limit.type, "size");
  assert.equal(byKey.prompt.multiline, true);
  assert.equal(byKey.tags.type, "list");
  assert.equal(byKey.extra_flag.described, false);
  assert.equal(byKey.extra_flag.type, "boolean");

  // Real files-open-with manifest & schema
  const fowManifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../files-open-with/mod.json"), "utf8"),
  );
  const fowSchema = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../files-open-with/mod.schema.json"), "utf8"),
  );
  assert.equal(modTitle("files-open-with", fowManifest), "Open File With");
  assert.match(fowSchema.description, /per-device local/i);
  const fowFields = fieldsOf(fowSchema, fowManifest.settings);
  assert.equal(fowFields.length, 1);
  assert.equal(fowFields[0].key, "syntax");
  assert.equal(fowFields[0].default, "editor");
  assert.match(fowFields[0].description, /per-device local/i);

  // Real remote-file manifest & schema
  const rfRaw = fs.readFileSync(path.join(__dirname, "../remote-file/mod.json"), "utf8");
  const rfManifest = JSON.parse(rfRaw);
  const rfSchema = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../remote-file/mod.schema.json"), "utf8"),
  );
  assert.match(rfSchema.description, /per-device local/i);
  const rfFields = fieldsOf(rfSchema, rfManifest.settings);
  const rfByKey = Object.fromEntries(rfFields.map((f) => [f.key, f]));
  assert.equal(rfByKey["viewers.mp4"].described, true);
  assert.equal(rfByKey["viewers.mp4"].default, "system-open");
  assert.equal(rfByKey["viewers.mp4"].keepDefault, true);
  assert.equal(rfByKey["viewers.json"].default, "files-open-with");
  assert.equal(rfByKey["viewers.*"].described, true);
  assert.equal(rfByKey["viewers.*"].keepDefault, true);
  assert(Array.isArray(rfByKey["viewers.*"].default));
  assert(rfByKey["viewers.*"].default.includes("{path}"));

  // --- Defaults, isChanged, changedValues, reset (editManifest) ---
  assert.equal(isChanged(byKey.retries, 3), false);
  assert.equal(isChanged(byKey.retries, 5), true);
  assert.equal(isChanged(byKey.retries, undefined), false);
  assert.deepEqual(changedValues(sampleFields, { retries: 5, enabled: true }), { retries: 5 });

  // Normal field reset removes key (and empty settings object)
  const rawNormal = JSON.stringify({ title: "Demo", settings: { retries: 5 } }, null, 2) + "\n";
  const afterNormalReset = JSON.parse(editManifest(rawNormal, byKey.retries, byKey.retries.default));
  assert.equal(afterNormalReset.settings, undefined);

  // keepDefault field reset writes default instead of deleting key
  const rfCustom = editManifest(rfRaw, rfByKey["viewers.mp4"], "files-open-with");
  assert.equal(getPath(JSON.parse(rfCustom).settings, "viewers.mp4"), "files-open-with");
  const rfReset = editManifest(rfCustom, rfByKey["viewers.mp4"], rfByKey["viewers.mp4"].default);
  assert.equal(getPath(JSON.parse(rfReset).settings, "viewers.mp4"), "system-open");

  const rfStarReset = editManifest(rfRaw, rfByKey["viewers.*"], undefined);
  assert.deepEqual(getPath(JSON.parse(rfStarReset).settings, "viewers.*"), rfByKey["viewers.*"].default);

  // --- parseInput & problemWith ---
  assert.deepEqual(parseInput(byKey.retries, "7"), { value: 7 });
  assert.ok(parseInput(byKey.retries, "99").error);
  assert.deepEqual(parseInput(byKey.timeout, "30s"), { value: "30s" });
  assert.ok(problemWith(byKey.timeout, "forever"));
  assert.equal(showValue(["a", "b"]), "a, b");

  // --- lostValues ---
  const kept = { version: "0.1.0", values: { retries: 8 } };
  assert.deepEqual(lostValues(kept, sampleFields, { version: "0.2.0", settings: { retries: 3 } }), { retries: 8 });
  assert.deepEqual(lostValues(kept, sampleFields, { version: "0.2.0", settings: { retries: 8 } }), {});

  // --- installedRows & filterInstalled ---
  const rows = installedRows(
    [
      { name: "files-open-with", manifest: fowManifest },
      { name: "built-in", manifest: { title: "Built In", version: "1.0.0" } },
    ],
    new Set(["built-in"]),
  );
  assert.equal(filterInstalled(rows, "yours", "open file").length, 1);
  assert.equal(filterInstalled(rows, "herdr", "built").length, 1);

  console.log("Better Config checks passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
