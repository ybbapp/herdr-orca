// node mods/usage-limits/check.cjs: Antigravity (agy) usage parsing, API spend, and bar/card integration.
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const agyMod = await import(pathToFileURL(path.join(__dirname, "providers/agy.js")).href);
  const { PROVIDERS } = await import(pathToFileURL(path.join(__dirname, "providers/index.js")).href);
  const { barModel, cardModel } = await import(pathToFileURL(path.join(__dirname, "lib/view.js")).href);
  const { effectivePrefs, toggleMachine, toggleProvider, toggleShowBars, toggleShowSpend, toggleWindow } = await import(pathToFileURL(path.join(__dirname, "lib/prefs.js")).href);
  const { buildSnapshot, machineBarModels, machineCardModels, parseSnapshot } = await import(pathToFileURL(path.join(__dirname, "lib/sync.js")).href);
  const { compactBarWidth, dualBarGroups, dualBarModel, machineDualBarGroups } = await import(pathToFileURL(path.join(__dirname, "lib/view.js")).href);
  const {
    coerceSpend, formatCost, isSpendCurrent, localDate, modelLabel, parseSpend, spendBarText, spendBarWidth, spendCard,
  } = await import(pathToFileURL(path.join(__dirname, "lib/spend.js")).href);

  assert.ok(PROVIDERS.some((p) => p.id === "agy"), "agy provider is registered");

  const now = Math.floor(Date.parse("2026-12-15T06:20:00Z") / 1000);
  const sample = JSON.stringify({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 1 },
              { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-15T10:20:00Z" },
            ],
          },
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.4828596, reset_time: "2026-12-21T04:09:36Z" },
              { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.8406747, reset_time: "2026-12-15T10:48:35Z" },
            ],
          },
        ],
      },
    },
  });

  // 1. Orders primary Gemini group first and 5h before weekly within each group.
  const report = agyMod.parse(sample, now);
  assert.equal(report.status, "ok");
  assert.deepEqual(
    report.windows.map((w) => [w.id, w.short, w.long, w.percent]),
    [
      ["gemini-5h", "5h", "Gemini · 5-hour", 16],
      ["gemini-weekly", "wk", "Gemini · Weekly", 52],
      ["3p-5h", "3P 5h", "Claude & GPT · 5-hour", 25],
      ["3p-weekly", "3P wk", "Claude & GPT · Weekly", 0],
    ],
  );
  assert.equal(report.windows[0].durationSec, 5 * 3600);
  assert.equal(report.windows[1].durationSec, 7 * 24 * 3600);
  assert.equal(report.windows[3].resetsAt, null);

  // 2. Compact bar hides 3P by default, while hover card still shows all 4 windows.
  assert.equal(report.windows[0].barDefault, undefined);
  assert.equal(report.windows[1].barDefault, undefined);
  assert.equal(report.windows[2].barDefault, false);
  assert.equal(report.windows[3].barDefault, false);

  const states = { agy: { report, lastGood: report, installed: true } };
  const prefs = effectivePrefs(null, { showRemaining: true });
  const bar = barModel(states, prefs, now, [agyMod.default]);
  assert.equal(bar.groups.length, 1);
  assert.equal(bar.groups[0].icon, "icons/antigravity.svg");
  assert.deepEqual(
    bar.groups[0].segments.map((s) => s.compact),
    ["16%(4h)", "52%(6d)"],
  );

  // Opting a 3P window back in via Settings shows it on the bar; toggling again hides it.
  const optedIn = toggleWindow(prefs, "agy", "3p-5h", false);
  assert.deepEqual(
    barModel(states, optedIn, now, [agyMod.default]).groups[0].segments.map((s) => s.compact),
    ["16%(4h)", "25% 3P 5h", "52%(6d)"],
  );
  assert.deepEqual(
    barModel(states, toggleWindow(optedIn, "agy", "3p-5h", false), now, [agyMod.default]).groups[0].segments.map((s) => s.compact),
    ["16%(4h)", "52%(6d)"],
  );

  const card = cardModel(states, now, [agyMod.default]);
  assert.equal(card.groups[0].name, "Antigravity");
  assert.deepEqual(
    card.groups[0].rows.map((r) => [r.long, r.percent]),
    [
      ["Claude & GPT · Weekly", "0%"],
      ["Gemini · 5-hour", "16%"],
      ["Claude & GPT · 5-hour", "25%"],
      ["Gemini · Weekly", "52%"],
    ],
  );

  const { makeWindow } = await import("./lib/report.js");
  const limits = [101, 99.9, -1, 100, 0].map((percent, id) =>
    makeWindow({ id, short: "5h", percent, resetsAt: id === 4 ? now : null }));
  const full = { agy: { report: { ...report, windows: limits } } };
  const segments = barModel(full, prefs, now, [agyMod.default]).groups[0].segments;
  const rows = cardModel(full, now, [agyMod.default]).groups[0].rows;
  assert.deepEqual(rows.map(r => r.percent), ["0%", "99%", "100%", "100%", "—"]);
  assert.deepEqual(segments.map(s => s.fill), [0, 0.99, 1, 1, 0]);
  assert.equal(segments[2].level, "hot");
  assert.match(rows[2].hint, /Limit reached/);

  // 2b. Providers with no data are hidden from both bar and card; providers with lastGood stay visible.
  const claudeStub = { id: "claude", name: "Claude", icon: "icons/claude.svg" };
  const codexStub = { id: "codex", name: "Codex", icon: "icons/codex.svg" };
  const mixedStates = {
    claude: {
      installed: true,
      report: { status: "error", message: "No reply", plan: null, observedAt: now, source: "claude CLI", windows: [] },
      lastGood: null,
    },
    codex: {
      installed: true,
      report: { status: "error", message: "timeout", plan: null, observedAt: now, source: "codex", windows: [] },
      lastGood: report,
    },
    agy: { installed: true, report: null, lastGood: null },
  };
  const mixedBar = barModel(mixedStates, prefs, now, [claudeStub, codexStub, agyMod.default]);
  assert.deepEqual(mixedBar.groups.map((g) => g.providerId), ["codex"]);
  assert.equal(mixedBar.groups[0].mark, "!");
  const mixedCard = cardModel(mixedStates, now, [claudeStub, codexStub, agyMod.default]);
  assert.deepEqual(mixedCard.groups.map((g) => g.providerId), ["codex"]);

  // 3. Single-group response omits redundant group prefix in long labels and accepts pretty JSON.
  const single = agyMod.parse(
    JSON.stringify(
      {
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.9 }],
              },
            ],
          },
        },
      },
      null,
      2,
    ),
    now,
  );
  assert.equal(single.status, "ok");
  assert.equal(single.windows[0].long, "5-hour");
  assert.equal(single.windows[0].percent, 10);

  // 4. Error / empty responses.
  assert.equal(agyMod.parse("", now).status, "error");
  assert.equal(agyMod.parse(JSON.stringify({ status: "ERROR", error: "not logged in" }), now).message, "not logged in");
  assert.equal(agyMod.parse(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }), now).status, "unavailable");

  // 5. Per-machine snapshot publishing: includes only visible providers that have data.
  const localPrefsHideClaude = toggleProvider(prefs, "claude");
  const snap = buildSnapshot(
    {
      claude: { installed: true, report, lastGood: report },
      codex: { installed: true, report: { status: "error", message: "no reply", plan: null, observedAt: now, source: "codex", windows: [] }, lastGood: null },
      agy: { installed: true, report, lastGood: report },
    },
    localPrefsHideClaude,
    [claudeStub, codexStub, agyMod.default],
  );
  assert.deepEqual(Object.keys(snap.states), ["agy"], "hidden and empty providers are not published");
  const roundTripped = parseSnapshot(JSON.stringify(snap));
  assert.ok(roundTripped);
  assert.deepEqual(Object.keys(roundTripped.states), ["agy"]);
  assert.equal(parseSnapshot("not json"), null);
  assert.equal(parseSnapshot(JSON.stringify({ version: 2, states: {} })), null);

  // 6. Multi-machine bar/card models: local first, remotes sorted, hiddenMachines hides remote on bar only.
  const remoteAgyReport = agyMod.parse(
    JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.6, reset_time: "2026-12-15T09:20:00Z" }],
            },
            {
              name: "Claude and GPT models",
              buckets: [{ id: "3p-5h", window: "5h", remaining_fraction: 0.9 }],
            },
          ],
        },
      },
    }),
    now,
  );
  const eloSnap = buildSnapshot({ agy: { installed: true, report: remoteAgyReport, lastGood: remoteAgyReport } }, prefs, [agyMod.default]);
  const vpsSnap = buildSnapshot(
    { agy: { installed: true, report: remoteAgyReport, lastGood: remoteAgyReport } },
    toggleWindow(prefs, "agy", "3p-5h", false),
    [agyMod.default],
  );
  const remoteMap = { vps: vpsSnap, elo: eloSnap };
  const multiBar = machineBarModels(states, remoteMap, prefs, now, [agyMod.default]);
  assert.deepEqual(
    multiBar.machines.map((m) => m.id),
    [null, "elo", "vps"],
  );
  // elo hides 3P on bar by default; vps opted 3P into its own shared visibility.
  assert.deepEqual(multiBar.machines[1].groups[0].segments.map((s) => s.compact), ["40%(3h)"]);
  assert.deepEqual(multiBar.machines[2].groups[0].segments.map((s) => s.compact), ["10% 3P 5h", "40%(3h)"]);

  // Viewer hiding a remote machine hides it from bar only, keeping hover card complete.
  const hideElo = toggleMachine(prefs, "elo");
  assert.deepEqual(
    machineBarModels(states, remoteMap, hideElo, now, [agyMod.default]).machines.map((m) => m.id),
    [null, "vps"],
  );
  assert.deepEqual(
    machineCardModels(states, remoteMap, now, [agyMod.default]).machines.map((m) => m.id),
    [null, "elo", "vps"],
  );

  // 7. Today's API spend: quoted CSV, API vs subscription, unpriced "+", cross-day, sharing.
  const epoch = (iso) => Math.floor(Date.parse(iso) / 1000);
  const SGT = -480;
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(0.23), "$0.23");
  assert.equal(formatCost(12.34), "$12.34");
  assert.equal(formatCost(123.4), "$123.4");
  assert.equal(formatCost(12.34, true), "$12.34+");

  // Columns are deliberately not in magpie's order. A quoted comma sits before cost.
  const raw = [
    "error_message,provider_account,status,cost_usd,requested_model,agent,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens,provider_key_id",
    "ok,,200,1.50,plain,OpenCode,10,1,0,0,0,key-1",
    '"skip, me",subscriber@example.com,200,9.99,codex/gpt,codex,10,10,0,0,0,',
    '"multi',
    'line, ""still""",,200,3.25,"elo/gpt, ""fast""",OpenCode,4,2,1,0,1,key-2',
    "",
    ",,200,,elo/deepseek,Codex,3,0,0,0,0,key-3",
    "nope,,499,,failed,agy,0,0,0,0,0,",
    ",,499,,failed-tokens,agy,2,0,0,0,0,",
    "0,,200,0,free,Mypeless,1,0,0,0,0,",
    '"space",   ,200,0.50,ws,Codex,1,0,0,0,0,',
  ].join("\n");
  const at = epoch("2026-12-16T06:00:00Z"); // 14:00 in UTC+8
  const spend = parseSpend(raw, at, { tzOffsetMin: SGT });
  assert.equal(spend.date, "2026-12-16");
  assert.equal(spend.tzOffsetMin, SGT);
  assert.equal(spend.calls, 7, "subscription row is not a call");
  assert.equal(spend.costUsd, 5.25, "subscription $9.99 is excluded; whitespace account counts as API");
  assert.equal(spend.unpricedCalls, 2, "empty cost + success, and empty cost + tokens; errors without tokens are not unpriced");
  assert.equal(spend.tokens.input, 21);
  assert.equal(spend.tokens.output, 3);
  assert.equal(spend.tokens.cacheRead, 1);
  assert.equal(spend.tokens.cacheWrite, 0);
  assert.equal(spend.tokens.reasoning, 1);
  assert.equal(spend.tokens.total, 26);
  assert.equal(spend.byModel[0].key, 'elo/gpt, "fast"');
  assert.equal(spend.byModel[0].costUsd, 3.25);
  assert.equal(spendBarText(spend), "API $5.25+");
  const spendView = spendCard(spend);
  assert.equal(spendView.title, "Today's API spend");
  assert.equal(spendView.total, "$5.25+");
  assert.match(spendView.summary, /7 calls/);
  assert.match(spendView.summary, /2 unpriced/);
  assert.ok(spendView.rows.length <= 4);
  assert.equal(spendView.rows[0].label, 'elo/gpt, "fast"');
  assert.equal(spendView.rows[0].tag, "elo");
  assert.equal(spendView.rows[0].name, 'gpt, "fast"');
  assert.equal(spendView.rows[0].cost, "$3.25");
  assert.equal(modelLabel("gpt-6-luna").tag, null);
  assert.equal(modelLabel("gateway/gpt-6.3-astra").tag, "gateway");
  assert.equal(modelLabel("gateway/gpt-6.3-astra").name, "gpt-6.3-astra");
  assert.equal(modelLabel("foo bar/baz").tag, null, "a spaced prefix is not a route tag");
  assert.equal(modelLabel("a/b/c").name, "b/c");

  // Same rows, magpie column order and CRLF, must not depend on indexes.
  const magpieOrder = "time,agent,requested_model,provider,model,input_tokens,output_tokens,cache_write_tokens,cache_read_tokens,reasoning_tokens,cost_usd,status,provider_key_id,provider_account";
  const reshuffled = [
    magpieOrder,
    "t,OpenCode,plain,elo,plain,10,1,0,0,0,1.50,200,key-1,",
    "t,codex,codex/gpt,codex,codex,10,10,0,0,0,9.99,200,,subscriber@example.com",
  ].join("\r\n") + "\r\n";
  const reshuffledSpend = parseSpend(reshuffled, at, { tzOffsetMin: SGT });
  assert.equal(reshuffledSpend.calls, 1);
  assert.equal(reshuffledSpend.costUsd, 1.5);

  assert.equal(parseSpend("", at), null);
  assert.equal(parseSpend("cost_usd,status\n1,200\n", at), null, "cannot classify without provider_account");
  assert.equal(parseSpend('provider_account,cost_usd\n"broken,at', at), null);
  const emptyDay = parseSpend("provider_account,cost_usd,status\n", at, { tzOffsetMin: SGT });
  assert.equal(emptyDay.calls, 0);
  assert.equal(isSpendCurrent(emptyDay, at), false, "an empty day is hidden, not shown as $0");

  // Top 4 by cost, not by CSV order. Fifth model and agent are dropped.
  const rankCsv = [
    "provider_account,cost_usd,status,requested_model,agent",
    ",5,200,m5,a5",
    ",1,200,m1,a1",
    ",4,200,m4,a4",
    ",2,200,m2,a2",
    ",3,200,m3,a3",
  ].join("\n");
  const ranked = parseSpend(rankCsv, at, { tzOffsetMin: SGT });
  assert.deepEqual(ranked.byModel.map((r) => r.key), ["m5", "m4", "m3", "m2"]);
  assert.deepEqual(ranked.byAgent.map((r) => r.key), ["a5", "a4", "a3", "a2"]);
  assert.equal(spendCard(ranked).rows.length, 4);

  // Collector timezone is the expiry window: still "today" there after the viewer's midnight,
  // and gone at the collector's own midnight. No offset: do not keep yesterday just because it is recent.
  assert.equal(localDate(epoch("2026-12-16T16:30:00Z"), SGT), "2026-12-17");
  assert.equal(isSpendCurrent(spend, epoch("2026-12-16T15:00:00Z")), true); // 23:00 SGT
  assert.equal(isSpendCurrent(spend, epoch("2026-12-16T16:30:00Z")), false); // 00:30 SGT next day
  // Collected at 02:00 SGT Dec 16. Still that day at 06:00 SGT, which is still Dec 15 in UTC-8.
  const early = parseSpend(raw, epoch("2026-12-15T18:00:00Z"), { tzOffsetMin: SGT });
  assert.equal(early.date, "2026-12-16");
  assert.equal(isSpendCurrent(early, epoch("2026-12-15T22:00:00Z")), true);
  const noOffset = { ...early, tzOffsetMin: null };
  assert.equal(isSpendCurrent(noOffset, epoch("2026-12-15T22:00:00Z"), 480), false);
  assert.equal(isSpendCurrent({ ...spend, tzOffsetMin: null }, epoch("2026-12-16T08:00:00Z"), 0), true);
  // 18:00Z is still Dec 16 in UTC and already Dec 17 in SGT. A missing offset must
  // use the viewer zone. Number(null) === 0 used to pretend this was UTC and return true.
  const evening = epoch("2026-12-16T18:00:00Z");
  assert.equal(localDate(evening, 0), "2026-12-16");
  assert.equal(localDate(evening, SGT), "2026-12-17");
  const bare = { date: "2026-12-16", observedAt: epoch("2026-12-16T12:00:00Z"), tzOffsetMin: null, costUsd: 1.5, calls: 2 };
  assert.equal(coerceSpend(bare).tzOffsetMin, null);
  assert.equal(coerceSpend({ ...bare, tzOffsetMin: "" }).tzOffsetMin, null);
  assert.equal(coerceSpend({ ...bare, tzOffsetMin: false }).tzOffsetMin, null);
  assert.equal(coerceSpend({ ...bare, tzOffsetMin: 0 }).tzOffsetMin, 0, "a real UTC offset is kept");
  assert.equal(coerceSpend({ ...bare, costUsd: null }), null);
  assert.equal(coerceSpend({ ...bare, calls: null }), null);
  assert.equal(isSpendCurrent(bare, evening, SGT), false);
  assert.equal(isSpendCurrent({ ...bare, tzOffsetMin: 0 }, evening, SGT), true);
  const ahead = { ...spend, observedAt: epoch("2026-12-16T06:20:00Z") };
  assert.equal(isSpendCurrent(ahead, epoch("2026-12-16T06:00:00Z")), false, "a reading from the future is not current");

  const prefsOn = effectivePrefs(null, {});
  assert.equal(prefsOn.showSpend, true);
  const prefsOff = toggleShowSpend(prefsOn);
  assert.equal(prefsOff.showSpend, false);
  assert.equal(toggleShowSpend(prefsOff).showSpend, true);
  assert.equal(toggleShowBars(prefsOff).showSpend, false, "other toggles keep the spend switch");

  const withSpend = buildSnapshot({}, prefsOn, [], spend, at);
  assert.equal(withSpend.version, 1);
  assert.equal(withSpend.spend.costUsd, 5.25);
  assert.equal(withSpend.updatedAt, at);
  assert.equal(buildSnapshot({}, prefsOff, [], spend, at).spend, undefined, "off: do not publish spend");
  assert.equal(buildSnapshot({}, prefsOn, [], spend, epoch("2026-12-16T16:30:00Z")).spend, undefined, "yesterday is not published as today");
  assert.equal(buildSnapshot({}, prefsOn, [], emptyDay, at).spend, undefined);
  const roundSpend = parseSnapshot(JSON.stringify(withSpend));
  assert.equal(roundSpend.version, 1);
  assert.equal(roundSpend.spend.costUsd, 5.25);
  assert.deepEqual(roundSpend.spend.byModel.map((r) => r.key), spend.byModel.map((r) => r.key));

  const legacy = parseSnapshot(JSON.stringify({ version: 1, updatedAt: at, states: { agy: states.agy }, prefs: {} }));
  assert.equal(legacy.spend, null, "older snapshots stay valid");
  const badSpend = parseSnapshot(JSON.stringify({ version: 1, updatedAt: at, states: {}, spend: "nope" }));
  assert.ok(badSpend);
  assert.equal(badSpend.spend, null);

  const spendOnly = { elo: { version: 1, updatedAt: at, states: {}, prefs: {}, spend } };
  const staleSpend = { ...spend, date: "2026-12-15", observedAt: epoch("2026-12-15T12:00:00Z") };
  const staleOnly = { vps: { version: 1, updatedAt: staleSpend.observedAt, states: {}, prefs: {}, spend: staleSpend } };
  const noData = { idle: { version: 1, updatedAt: 0, states: {}, prefs: {}, spend: null } };

  const spendBar = machineBarModels({}, { ...spendOnly, ...staleOnly, ...noData }, prefsOn, at, []);
  assert.deepEqual(spendBar.machines.map((m) => m.id), ["elo"], "no subscription and no fresh spend stays hidden");
  assert.equal(spendBar.machines[0].groups.length, 0);
  assert.equal(spendBar.machines[0].spend.costUsd, 5.25);
  assert.equal(spendBarText(spendBar.machines[0].spend), "API $5.25+");

  const spendMixedBar = machineBarModels(states, spendOnly, prefsOn, at, [agyMod.default], spend);
  assert.deepEqual(spendMixedBar.machines.map((m) => m.id), [null, "elo"]);
  assert.ok(spendMixedBar.machines[0].groups.length > 0);
  assert.equal(spendMixedBar.machines[0].spend.calls, 7);

  const totals = {
    alpha: { ...spendOnly.elo, spend: { ...spend, costUsd: 10 } },
    beta: { ...spendOnly.elo, spend: { ...spend, costUsd: 2 } },
  };
  for (const model of [
    machineBarModels({}, totals, prefsOn, at, [], spend),
    machineCardModels({}, totals, at, [], spend, prefsOn),
  ]) {
    assert.deepEqual(model.machines.map((m) => m.id), [null, "beta", "alpha"], "local first regardless of spend, then remotes by cost");
  }

  const hiddenRemote = machineBarModels({}, spendOnly, toggleMachine(prefsOn, "elo"), at, []);
  assert.equal(hiddenRemote.empty, true, "hiddenMachines hides the remote bar, spend included");
  const hiddenCard = machineCardModels({}, spendOnly, at, [], null, prefsOn);
  assert.deepEqual(hiddenCard.machines.map((m) => m.id), ["elo"]);
  assert.equal(hiddenCard.machines[0].spend.costUsd, 5.25);

  const localOffBar = machineBarModels({}, spendOnly, prefsOff, at, [], spend);
  assert.deepEqual(localOffBar.machines.map((m) => m.id), ["elo"], "the local switch does not hide a remote's published spend");
  assert.equal(localOffBar.machines[0].spend.costUsd, 5.25);
  const localOffCard = machineCardModels({}, spendOnly, at, [], spend, prefsOff);
  assert.equal(localOffCard.machines[0].id, "elo");
  assert.equal(localOffCard.machines.find((m) => m.id == null), undefined);

  const wider = compactBarWidth(spendBar, 0, true);
  const without = compactBarWidth({ machines: spendBar.machines.map((m) => ({ ...m, spend: null })) }, 0, true);
  assert.equal(wider - without, spendBarWidth(spendBar.machines[0].spend));
  assert.ok(spendBarWidth(spend) > spendBarWidth({ ...spend, costUsd: 1, unpricedCalls: 0 }));

  // 7b. dualBarModel: picks highest 5h and 7d across visible machines/providers, skips expired, handles empty state.
  const claudeLive = {
    status: "ok",
    observedAt: now,
    source: "claude CLI",
    plan: "max",
    windows: [
      makeWindow({ id: "session", short: "5h", long: "5-hour", percent: 43, resetsAt: now + 3 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "weekly_all", short: "wk", long: "Weekly", percent: 32, resetsAt: now + 5 * 86400, durationSec: 7 * 86400 }),
    ],
  };
  const eloLive = {
    status: "ok",
    observedAt: now,
    source: "codex",
    plan: "pro",
    windows: [
      makeWindow({ id: "codex:primary", short: "5h", long: "5-hour", percent: 81, resetsAt: now + 2 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "codex:secondary", short: "wk", long: "Weekly", percent: 95, resetsAt: now - 60, durationSec: 7 * 86400 }), // expired, must be skipped
    ],
  };
  const eloDualSnap = buildSnapshot({ codex: { installed: true, report: eloLive, lastGood: eloLive } }, prefsOn, [claudeStub, codexStub, agyMod.default]);
  const dualMultiBar = machineBarModels(
    { claude: { installed: true, report: claudeLive, lastGood: claudeLive }, agy: { installed: true, report, lastGood: report } },
    { elo: eloDualSnap },
    prefsOn,
    now,
    [claudeStub, codexStub, agyMod.default],
  );
  const dual = dualBarModel(dualMultiBar, now);
  assert.equal(dual.empty, false);
  assert.equal(dual.fiveHour.percent, 81, "picks highest 5h across Local and elo");
  assert.equal(dual.fiveHour.fill, 0.81);
  assert.equal(dual.fiveHour.level, "warn");
  assert.equal(dual.fiveHour.source, "elo · Codex");
  assert.equal(dual.sevenDay.percent, 52, "skips expired 95% on elo and picks highest live 7d");
  assert.equal(dual.sevenDay.fill, 0.52);
  assert.equal(dual.sevenDay.source, "Local · Antigravity");
  assert.match(dual.tooltip, /5h 81%.*\(elo · Codex\)/);
  assert.match(dual.tooltip, /7d 52%.*\(Local · Antigravity\)/);

  // Respects hidden remote machine: hiding elo falls back to Local Claude 5h (43%).
  const dualLocalOnly = dualBarModel(
    machineBarModels(
      { claude: { installed: true, report: claudeLive, lastGood: claudeLive } },
      { elo: eloDualSnap },
      toggleMachine(prefsOn, "elo"),
      now,
      [claudeStub, codexStub],
    ),
    now,
  );
  assert.equal(dualLocalOnly.fiveHour.percent, 43);
  assert.equal(dualLocalOnly.fiveHour.source, "Local · Claude");
  assert.equal(dualLocalOnly.sevenDay.percent, 32);
  assert.equal(dualLocalOnly.sevenDay.source, "Local · Claude");

  // Expired-only and empty states.
  const expiredOnlyReport = {
    status: "ok",
    observedAt: now,
    source: "claude CLI",
    plan: null,
    windows: [
      makeWindow({ id: "session", short: "5h", long: "5-hour", percent: 90, resetsAt: now - 10, durationSec: 5 * 3600 }),
      makeWindow({ id: "weekly_all", short: "wk", long: "Weekly", percent: 88, resetsAt: now - 10, durationSec: 7 * 86400 }),
    ],
  };
  const dualExpired = dualBarModel(
    machineBarModels({ claude: { installed: true, report: expiredOnlyReport, lastGood: expiredOnlyReport } }, {}, prefsOn, now, [claudeStub]),
    now,
  );
  assert.equal(dualExpired.empty, true);
  assert.equal(dualExpired.fiveHour.percent, null);
  assert.equal(dualExpired.fiveHour.fill, 0);
  assert.equal(dualExpired.fiveHour.level, "ok");
  assert.equal(dualExpired.fiveHour.expired, true);
  assert.equal(dualExpired.sevenDay.percent, null);
  assert.equal(dualExpired.sevenDay.expired, true);
  assert.equal(dualExpired.tooltip, "Usage · No data");

  const dualEmpty = dualBarModel({ machines: [], empty: true }, now);
  assert.equal(dualEmpty.empty, true);
  assert.equal(dualEmpty.tooltip, "Usage · No data");

  // 7c. dualBarGroups: splits by provider in PROVIDERS order, picks max 5h & 7d per provider across machines, skips expired.
  const localCodexLive = {
    status: "ok",
    observedAt: now,
    source: "codex",
    plan: "pro",
    windows: [
      makeWindow({ id: "codex:primary", short: "5h", long: "5-hour", percent: 30, resetsAt: now + 3 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "codex:secondary", short: "wk", long: "Weekly", percent: 35, resetsAt: now + 5 * 86400, durationSec: 7 * 86400 }),
    ],
  };
  const dualGroupsBar = machineBarModels(
    {
      claude: { installed: true, report: claudeLive, lastGood: claudeLive },
      codex: { installed: true, report: localCodexLive, lastGood: localCodexLive },
      agy: { installed: true, report, lastGood: report },
    },
    { elo: eloDualSnap },
    prefsOn,
    now,
    [claudeStub, codexStub, agyMod.default],
  );
  const groups = dualBarGroups(dualGroupsBar, now);
  assert.deepEqual(groups.map((g) => g.providerId), ["claude", "codex", "agy"], "preserves PROVIDERS order");
  assert.equal(groups[0].name, "Claude");
  assert.equal(groups[0].icon, "icons/claude.svg");
  assert.equal(groups[0].fiveHour.percent, 43);
  assert.equal(groups[0].sevenDay.percent, 32);
  assert.match(groups[0].tooltip, /^Claude · 5h 43%.* · 7d 32%/);
  // Codex merges Local (30% 5h, 35% 7d) + elo (81% 5h, expired 95% 7d) → 81% 5h and 35% 7d.
  assert.equal(groups[1].name, "Codex");
  assert.equal(groups[1].icon, "icons/codex.svg");
  assert.equal(groups[1].dim, false);
  assert.equal(groups[1].fiveHour.percent, 81, "picks higher 5h from elo for Codex");
  assert.equal(groups[1].sevenDay.percent, 35, "skips expired elo 7d and keeps live Local 35% for Codex");
  assert.match(groups[1].tooltip, /^Codex · 5h 81%.* · 7d 35%/);
  assert.equal(groups[2].name, "Antigravity");
  assert.equal(groups[2].icon, "icons/antigravity.svg");
  assert.equal(groups[2].fiveHour.percent, 16);
  assert.equal(groups[2].sevenDay.percent, 52);
  assert.deepEqual(dualBarGroups({ machines: [], empty: true }, now), [], "empty bar returns []");

  // 7d. machineDualBarGroups: keeps each visible machine separate (Local first, remotes next), no masking, concise tooltips.
  const mRows = machineDualBarGroups(dualGroupsBar, now);
  assert.deepEqual(mRows.map((m) => m.key), ["local", "elo"], "keeps Local and elo as separate rows");
  assert.equal(mRows[0].label, "Local");
  assert.equal(mRows[0].remote, false);
  assert.deepEqual(mRows[0].groups.map((g) => g.providerId), ["claude", "codex", "agy"]);
  assert.equal(mRows[0].groups[1].fiveHour.percent, 30, "Local Codex 5h stays 30%, not masked by elo 81%");
  assert.equal(mRows[0].groups[1].tooltip, "Local · Codex · 5h 30% · 7d 35%");
  assert.equal(mRows[0].tooltip, "Local · Claude 43%/32% · Codex 30%/35% · Antigravity 16%/52%");
  assert.equal(mRows[1].label, "elo");
  assert.equal(mRows[1].remote, true);
  assert.deepEqual(mRows[1].groups.map((g) => g.providerId), ["codex"]);
  assert.equal(mRows[1].groups[0].fiveHour.percent, 81);
  assert.equal(mRows[1].groups[0].sevenDay.percent, null, "expired 7d on elo is skipped");
  assert.equal(mRows[1].groups[0].tooltip, "elo · Codex · 5h 81% · 7d —");
  assert.equal(mRows[1].tooltip, "elo · Codex 81%/—");
  // Respects hiddenMachines
  const mRowsHidden = machineDualBarGroups(
    machineBarModels({ codex: { installed: true, report: localCodexLive, lastGood: localCodexLive } }, { elo: eloDualSnap }, toggleMachine(prefsOn, "elo"), now, [codexStub]),
    now,
  );
  assert.deepEqual(mRowsHidden.map((m) => m.key), ["local"]);
  assert.deepEqual(machineDualBarGroups({ machines: [], empty: true }, now), []);

  // 8. Popup overlay via nextCommand("open"), height caps, Settings/Limits views, renderBar per-provider dual pills, and close() coordination.
  const fs = require("node:fs");
  const vm = require("node:vm");
  const { panelOnEnter } = await import(pathToFileURL(path.join(__dirname, "lib/view.js")).href);
  const { isMachineShown, isOnBar, isShown, toggleOnBar, toggleShowResetTime } = await import(pathToFileURL(path.join(__dirname, "lib/prefs.js")).href);
  const { parseSession, sessionOnBar, sessionView } = await import(pathToFileURL(path.join(__dirname, "lib/session.js")).href);
  const { visibleLocalSpend } = await import(pathToFileURL(path.join(__dirname, "lib/spend.js")).href);
  const { nextState } = await import(pathToFileURL(path.join(__dirname, "lib/state.js")).href);
  const { SNAPSHOT_FILE } = await import(pathToFileURL(path.join(__dirname, "lib/sync.js")).href);

  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const mainBody = mainSrc.replace(/^import .*;$/gm, "").replace("export default class", "class") + "\n({ UsageLimits })";
  const ulShared = new Map([["usage-limits.state", states]]);
  const ulClosed = [], ulRunCalls = [];
  let ulOverlaySeq = 0, ulLastOverlay = null, ulProps = {}, ulSidebarPx = 268, ulHoverCardUsed = 0, ulScrollbarIds = [], ulShellCalls = [], ulIds = [], ulClicks = new Map(), ulTooltips = new Map(), ulWidths = new Map();
  let ulCmdQueue = [], ulCmdWaiters = [];
  const ulPushCmd = (cmd) => (ulCmdWaiters.length ? ulCmdWaiters.shift()(cmd) : ulCmdQueue.push(cmd));
  const ulNextCommand = () => (ulCmdQueue.length ? Promise.resolve(ulCmdQueue.shift()) : new Promise((r) => ulCmdWaiters.push(r)));
  function ulEl(record) {
    let currentId = null;
    const node = new Proxy({}, {
      get: (_, k) => (...args) => {
        if (record) ulShellCalls.push(k);
        if (k === "id" && typeof args[0] === "string") {
          currentId = args[0];
          ulIds.push(args[0]);
        }
        if (k === "w" && currentId && typeof args[0] === "number" && !ulWidths.has(currentId)) ulWidths.set(currentId, args[0]);
        if (k === "on_click" && currentId && typeof args[0] === "function") ulClicks.set(currentId, args[0]);
        if (k === "tooltip" && currentId && typeof args[0] === "string") ulTooltips.set(currentId, args[0]);
        if (k === "when" && args[0]) args[1](node);
        return node;
      },
    });
    return node;
  }
  const ulEnv = {
    View: class {},
    div: () => ulEl(false),
    image: () => ulEl(false),
    svg: () => ulEl(false),
    h_flex: () => ulEl(false),
    v_flex: () => ulEl(true),
    HoverCard: { new: () => { ulHoverCardUsed++; return ulEl(false); } },
    ScrollHandle: { new: () => ({ released: false, release() { this.released = true; } }) },
    Scrollbar: { vertical: (id) => { ulScrollbarIds.push(id); return ulEl(false); } },
    exec: async () => ({ code: 1, stdout: "" }),
    focused: () => ({ terminal: null }),
    machines: () => [{ name: "elo", layout: "ok" }, { name: "vps", layout: "ok" }],
    theme: () => ({}),
    props: () => ulProps,
    layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: ulSidebarPx } }] }),
    run: (name, args) => ulRunCalls.push([name, args]),
    shared: (k) => ulShared.get(k),
    setShared: (k, v) => ulShared.set(k, v),
    appHome: () => "/app",
    readTextFile: async () => null,
    writeTextFile: async () => {},
    checking: () => false,
    openOverlay: (spec) => {
      const id = `ov-usage-${++ulOverlaySeq}`;
      ulLastOverlay = spec;
      ulProps = { ...spec.props, overlay: id };
      return id;
    },
    closeOverlay: (id) => ulClosed.push(id),
    nextCommand: ulNextCommand,
    window: () => ({ viewport_size: () => ({ width: 1280, height: 800 }) }),
    settings: () => ({ zoom: 1 }),
    PROVIDERS,
    compactBarWidth,
    dualBarGroups,
    dualBarModel,
    machineDualBarGroups,
    panelOnEnter,
    effectivePrefs,
    isMachineShown,
    isOnBar,
    isShown,
    toggleMachine,
    toggleOnBar,
    toggleProvider,
    toggleShowBars,
    toggleShowResetTime,
    toggleShowSpend,
    toggleWindow,
    parseSession,
    sessionOnBar,
    sessionView,
    coerceSpend,
    formatCost,
    isSpendCurrent,
    parseSpend,
    spendBarText,
    spendCard,
    visibleLocalSpend,
    nextState,
    SNAPSHOT_FILE,
    buildSnapshot,
    machineBarModels,
    machineCardModels,
    parseSnapshot,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
  };
  const { UsageLimits } = vm.runInNewContext(mainBody, ulEnv);
  const ulCx = { spawn(fn) { fn(ulCx); }, timer: { every() {} }, notify() {} };
  const ulBar = new UsageLimits();
  ulProps = { align: "right" };
  ulBar.init({}, ulCx);
  ulBar.viewport = { width: 1280, height: 800 };

  // renderBar renders horizontal single-row multi-machine bars without HoverCard, with dynamic layout.resize width and concise tooltips.
  assert.ok(!mainSrc.includes("HoverCard"), "HoverCard must be completely removed from usage-limits/main.js");
  const freshNow = Math.floor(Date.now() / 1000);
  const liveCodex = {
    status: "ok",
    observedAt: freshNow,
    source: "codex",
    plan: "pro",
    windows: [
      makeWindow({ id: "codex:primary", short: "5h", long: "5-hour", percent: 63, resetsAt: freshNow + 3 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "codex:secondary", short: "wk", long: "Weekly", percent: 35, resetsAt: freshNow + 5 * 86400, durationSec: 7 * 86400 }),
    ],
  };
  const liveAgy = {
    status: "ok",
    observedAt: freshNow,
    source: "agy",
    plan: null,
    windows: [
      makeWindow({ id: "gemini-5h", short: "5h", long: "Gemini · 5-hour", percent: 16, resetsAt: freshNow + 4 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "gemini-weekly", short: "wk", long: "Gemini · Weekly", percent: 52, resetsAt: freshNow + 6 * 86400, durationSec: 7 * 86400 }),
    ],
  };
  const liveClaude = {
    status: "ok",
    observedAt: freshNow,
    source: "claude CLI",
    plan: "max",
    windows: [
      makeWindow({ id: "session", short: "5h", long: "5-hour", percent: 43, resetsAt: freshNow + 3 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "weekly_all", short: "wk", long: "Weekly", percent: 32, resetsAt: freshNow + 5 * 86400, durationSec: 7 * 86400 }),
    ],
  };
  const eloLiveFresh = {
    status: "ok",
    observedAt: freshNow,
    source: "agy",
    plan: null,
    windows: [
      makeWindow({ id: "gemini-5h", short: "5h", long: "Gemini · 5-hour", percent: 1, resetsAt: freshNow + 4 * 3600, durationSec: 5 * 3600 }),
      makeWindow({ id: "gemini-weekly", short: "wk", long: "Gemini · Weekly", percent: 17, resetsAt: freshNow + 6 * 86400, durationSec: 7 * 86400 }),
    ],
  };
  const eloFreshSnap = buildSnapshot({ agy: { installed: true, report: eloLiveFresh, lastGood: eloLiveFresh } }, prefsOn, [agyMod.default]);
  ulShared.set("usage-limits.state", {
    codex: { installed: true, report: liveCodex, lastGood: liveCodex },
    agy: { installed: true, report: liveAgy, lastGood: liveAgy },
  });
  ulShared.set("usage-limits.remotes", { elo: eloFreshSnap });
  const resetBarCapture = () => {
    ulHoverCardUsed = 0;
    ulIds = [];
    ulClicks.clear();
    ulTooltips.clear();
    ulWidths.clear();
  };
  resetBarCapture();
  ulRunCalls.length = 0;
  ulProps = { align: "left" };
  ulBar.anchor = { x: 118, y: 772, width: 280, height: 28 };
  ulBar.renderBar(ulCx);
  assert.equal(ulHoverCardUsed, 0, "renderBar must never create HoverCard");
  assert.ok(ulIds.includes("ul-used"), "must render clickable ul-used container");
  assert.ok(ulIds.includes("ul-machine-local") && ulIds.includes("ul-machine-elo"), "must render separate Local and elo sections");
  assert.ok(ulIds.includes("ul-sep-elo"), "must render vertical divider between machines");
  assert.ok(ulIds.includes("ul-provider-local-codex") && ulIds.includes("ul-provider-local-agy"));
  assert.ok(ulIds.includes("ul-provider-elo-agy"));
  assert.equal(ulWidths.get("ul-bar-local-codex-5h"), 30, "bottom bar uses 30px miniBars");
  assert.equal(ulWidths.get("ul-bar-elo-agy-7d"), 30);
  assert.equal(ulTooltips.get("ul-provider-elo-agy"), "elo · Antigravity · 5h 1% · 7d 17%");
  assert.equal(ulTooltips.get("ul-machine-local"), "Local · Codex 63%/35% · Antigravity 16%/52%");
  assert.equal(ulTooltips.get("ul-machine-elo"), "elo · Antigravity 1%/17%");
  const twoMachineResize = ulRunCalls.at(-1);
  assert.equal(twoMachineResize[0], "layout.resize");
  assert.equal(twoMachineResize[1].id, "usage-limits");
  assert.ok(twoMachineResize[1].px > 180 && twoMachineResize[1].px <= 520, `2-machine width out of range: ${twoMachineResize[1].px}`);

  // Adding a 3rd provider on Local widens the bottom-bar block further (still clamped <= 520).
  ulShared.set("usage-limits.state", {
    claude: { installed: true, report: liveClaude, lastGood: liveClaude },
    codex: { installed: true, report: liveCodex, lastGood: liveCodex },
    agy: { installed: true, report: liveAgy, lastGood: liveAgy },
  });
  resetBarCapture();
  ulBar.renderBar(ulCx);
  const widerResize = ulRunCalls.at(-1);
  assert.equal(widerResize[0], "layout.resize");
  assert.ok(widerResize[1].px > twoMachineResize[1].px && widerResize[1].px <= 520, "more providers must widen usage-limits block within 520px cap");

  // Empty state falls back to gauge + 'Usage' and 76px minimum width.
  ulShared.set("usage-limits.state", {});
  ulShared.set("usage-limits.remotes", {});
  resetBarCapture();
  ulBar.renderBar(ulCx);
  assert.ok(ulIds.includes("ul-empty"));
  assert.equal(ulTooltips.get("ul-used"), "Usage limits");
  assert.equal(JSON.stringify(ulRunCalls.at(-1)), JSON.stringify(["layout.resize", { id: "usage-limits", px: 76 }]), "empty state must resize to 76px minimum");
  ulShared.set("usage-limits.state", states);

  // Clicking bottom-bar area opens left-aligned popup pinned to left edge (x = 8); clicking again closes it.
  resetBarCapture();
  ulProps = { align: "left" };
  ulBar.anchor = { x: 120, y: 772, width: 220, height: 28 };
  ulBar.renderBar(ulCx);
  ulLastOverlay = null;
  ulClicks.get("ul-used")();
  assert.ok(ulLastOverlay, "clicking ul-used must open usage popup");
  assert.equal(ulLastOverlay.at.x, 8, "left-aligned popup must pin to screen left edge (x = 8)");
  assert.ok(ulLastOverlay.at.x >= 8 && ulLastOverlay.at.x + 360 <= 1280 - 8);
  assert.ok(ulLastOverlay.at.y >= 8 && ulLastOverlay.at.y + ulLastOverlay.height <= 800 - 8);
  const openedId = ulShared.get("orca.bottom-popup")?.overlayId;
  assert.ok(openedId);
  ulProps = { align: "left" };
  ulClicks.get("ul-used")();
  assert.equal(ulClosed.at(-1), openedId, "clicking ul-used while open must close the popup");
  assert.equal(ulShared.get("orca.bottom-popup")?.active, null);

  // Left-aligned popup always pins x = 8 regardless of anchor.x (0, 120, 240)
  for (const ax of [0, 120, 240]) {
    ulShared.delete("orca.bottom-popup");
    ulProps = { align: "left" };
    ulBar.anchor = { x: ax, y: 772, width: 220, height: 28 };
    ulBar.open();
    assert.equal(ulLastOverlay.at.x, 8, `expected at.x === 8 when align="left" and anchor.x = ${ax}`);
    assert.equal(ulLastOverlay.at.y, Math.max(8, Math.min(772 - ulLastOverlay.height - 6, 800 - ulLastOverlay.height - 8)));
  }

  // Right-aligned popup keeps existing right-alignment logic
  ulShared.delete("orca.bottom-popup");
  ulProps = { align: "right" };
  ulBar.anchor = { x: 900, y: 772, width: 200, height: 28 };
  ulBar.open();
  assert.equal(ulLastOverlay.at.x, 900 + 200 - 360, "right-aligned popup must preserve right-edge alignment");

  // Receiving "open" via nextCommand closes previous overlay & opens Usage popup
  ulProps = { align: "left" };
  ulShared.set("orca.bottom-popup", { active: "inbox", last: "inbox", overlayId: "ov-inbox-prev" });
  ulPushCmd("open");
  await new Promise((r) => setImmediate(r));
  assert.equal(ulClosed.at(-1), "ov-inbox-prev");
  assert.ok(ulLastOverlay, "openOverlay must be called on 'open' command");
  assert.equal(ulLastOverlay.mod, "usage-limits");
  assert.equal(ulLastOverlay.kind, "popup");
  assert.equal(ulLastOverlay.width, 360);
  assert.equal(ulLastOverlay.props.view, "popup");
  assert.equal(ulLastOverlay.props.panel, "limits");
  assert.ok(ulLastOverlay.height >= 180 && ulLastOverlay.height <= 480);
  assert.equal(JSON.stringify(ulShared.get("orca.bottom-popup")), JSON.stringify({ active: "usage", last: "usage", overlayId: ulShared.get("orca.bottom-popup").overlayId }));
  assert.equal(ulShared.get("orca.bottom-popup").active, "usage");

  // Height cap tests for Settings & Limits views on small and large viewports
  const smallCap = ulBar.popupHeight("settings", 360);
  assert.ok(smallCap <= 360 - 64 && smallCap >= 220, `unexpected small viewport settings height: ${smallCap}`);
  const largeCap = ulBar.popupHeight("settings", 1200);
  assert.ok(largeCap <= 480 && largeCap >= 220, `unexpected large viewport settings height: ${largeCap}`);
  const limitsSmall = ulBar.popupHeight("limits", 320, machineCardModels(states, remoteMap, now, [agyMod.default], spend, prefsOn));
  assert.ok(limitsSmall <= 320 - 64, `limits height exceeded small viewport cap: ${limitsSmall}`);

  // Popup view renders Limits and Settings with scrollable container and no outer border/shadow
  ulProps = { ...ulLastOverlay.props, overlay: "ov-usage-1" };
  const ulPopup = new UsageLimits();
  ulPopup.init({}, ulCx);
  assert.equal(ulPopup.popup, true);
  assert.ok(ulPopup.scroll, "popup view must create ScrollHandle");
  ulScrollbarIds = [];
  ulShellCalls = [];
  ulIds = [];
  ulClicks.clear();
  ulTooltips.clear();
  ulShared.set("cli-updater.summary", { cliUpdates: 2, outdatedAgents: 1, checkedAt: Date.now(), busy: false });
  ulPopup.render(ulCx);
  assert.ok(ulScrollbarIds.includes("ul-panel-scroll"), "limits popup must render vertical scrollbar");
  assert.ok(!ulShellCalls.includes("shadow_lg"), "popup shell must not draw duplicate shadow_lg");
  assert.ok(!ulShellCalls.includes("on_hover"), "popup shell must not attach hover-close handler");
  assert.ok(ulIds.includes("ul-cli-updates"), "limits popup footer must include ul-cli-updates button");
  assert.ok(ulIds.includes("ul-cli-updates-dot"), "ul-cli-updates must show indicator dot when updates/outdated agents exist");
  assert.equal(ulTooltips.get("ul-cli-updates"), "CLI & Agent Updates · 2 CLI updates · 1 outdated agent");
  ulRunCalls.length = 0;
  ulClicks.get("ul-cli-updates")();
  assert.equal(JSON.stringify(ulRunCalls.at(-1)), JSON.stringify(["mod.open", { name: "cli-updater" }]), "clicking ul-cli-updates must open cli-updater mod");

  ulPopup.show("settings", ulCx);
  ulScrollbarIds = [];
  ulPopup.render(ulCx);
  assert.ok(ulScrollbarIds.includes("ul-panel-scroll"), "settings popup must render vertical scrollbar");

  // Stale close() must not clear a newer overlay state
  ulShared.set("orca.bottom-popup", { active: "inbox", last: "inbox", overlayId: "ov-inbox-new" });
  ulPopup.close();
  assert.equal(JSON.stringify(ulShared.get("orca.bottom-popup")), JSON.stringify({ active: "inbox", last: "inbox", overlayId: "ov-inbox-new" }));

  // Matching close() clears active & overlayId, preserves last, and releases ScrollHandle
  ulProps = { view: "popup", panel: "limits", overlay: "ov-usage-2" };
  const ulPopup2 = new UsageLimits();
  ulPopup2.init({}, ulCx);
  const sh = ulPopup2.scroll;
  ulShared.set("orca.bottom-popup", { active: "usage", last: "usage", overlayId: "ov-usage-2" });
  ulPopup2.close();
  assert.equal(sh.released, true);
  assert.equal(JSON.stringify(ulShared.get("orca.bottom-popup")), JSON.stringify({ active: null, last: "usage", overlayId: null }));

  console.log("usage-limits: ok");
})();
