#!/usr/bin/env node
// Model.js: companion semantics (owner state, Needs you, groups, badges,
// filters, bar badge). Run: node tests/model.test.js [snapshot.json]
const fs = require("fs"), path = require("path"), assert = require("assert")
const src = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8").replace(/^\.pragma library\s*/, "")
const mod = { exports: {} }
new Function("module", src)(mod)
const M = mod.exports

const NOW = Date.parse("2026-11-10T12:00:00Z")
const ago = s => new Date(NOW - s * 1000).toISOString()
const T = 300 * 1000
const S = (o) => ({ state: "running", runtimeState: "live", activity: "idle", subagentsRunning: 0, backgroundRunning: 0,
  agent: "claude", profile: "cc", cwd: "/w/app", project: "app", updatedAt: ago(30), createdAt: ago(3600),
  group: null, work: {}, ...o })

// owner state
assert.strictEqual(M.ownerState(S({ state: "stopped" }), true, 0, NOW, T), "ended", "ended wins over attention")
assert.strictEqual(M.ownerState(S({ runtimeState: "lost" }), false, 0, NOW, T), "ended")
assert.strictEqual(M.ownerState(S({ runtimeState: "conflict" }), false, 0, NOW, T), "problem")
assert.strictEqual(M.ownerState(S({ activity: "working" }), true, 0, NOW, T), "needs", "open attention → needs owner")
assert.strictEqual(M.ownerState(S({ activity: "blocked" }), false, 0, NOW, T), "needs")
assert.strictEqual(M.ownerState(S({ activity: "working" }), false, 0, NOW, T), "working")
assert.strictEqual(M.ownerState(S({}), false, NOW - 60e3, NOW, T), "working", "idle under threshold reads Working")
assert.strictEqual(M.ownerState(S({}), false, NOW - 400e3, NOW, T), "idle")
assert.strictEqual(M.ownerState(S({ subagentsRunning: 1 }), false, NOW - 400e3, NOW, T), "working", "subagent work keeps it Working")
assert.strictEqual(M.ownerState(S({ activity: "" }), false, 0, NOW, T), "nostate")

// clocks start at last update on first sight and persist
let clocks = M.trackClocks(null, [S({ id: "s-1", host: "local", updatedAt: ago(3600) })], NOW)
assert.strictEqual(clocks.idle["local/s-1"], NOW - 3600e3)
clocks = M.trackClocks(clocks, [S({ id: "s-1", host: "local", updatedAt: ago(5) })], NOW)
assert.strictEqual(clocks.idle["local/s-1"], NOW - 3600e3, "kept from previous snapshot")
clocks = M.trackClocks(clocks, [S({ id: "s-1", host: "local", activity: "working" })], NOW)
assert.strictEqual(clocks.idle["local/s-1"], undefined, "reset when no longer idle")

// work badge
assert.strictEqual(M.workBadge({ provider: "github", kind: "pr", id: "1412" }), "GH PR #1412")
assert.strictEqual(M.workBadge({ provider: "linear", kind: "issue", id: "ABC-1" }), "Linear ABC-1")
assert.strictEqual(M.workBadge({ provider: "github", id: "7" }), "GH #7")
assert.strictEqual(M.workBadge({ provider: "github" }), "")

// sub-sessions fold under their manager
assert.strictEqual(M.parentIdOf({ spawnedBy: "s-1" }), "s-1")
assert.strictEqual(M.parentIdOf({ spawned_by: { session_id: "s-1", daemon_id: "d-2" } }), "s-1")
assert.strictEqual(M.parentIdOf({ spawnedBy: "bad id" }), "")
assert.strictEqual(M.parentIdOf({}), "")

const R = (o) => { const s = S(o); const parentId = M.parentIdOf({ spawnedBy: s.spawnedBy, spawned_by: s.spawned_by });
  const host = s.host || "local"
  const group = s.group === undefined ? "Inbox" : s.group
  return { ...s, group: group, ownerState: M.ownerState({ ...s, state: "running" }, !!s.openAttention, 0, NOW, T),
    parentId: parentId, host: host, key: host + "/" + s.id } }
const manager = R({ id: "s-m", name: "manager", activity: "working" })
const workerA = R({ id: "s-w1", name: "worker one", activity: "working", spawnedBy: "s-m" })
const workerB = R({ id: "s-w2", name: "worker two", activity: "idle", spawnedBy: "s-m" })
const grand = R({ id: "s-g", name: "grandchild", activity: "working", spawnedBy: "s-w1" })
const orphan = R({ id: "s-o", name: "orphan", activity: "working", spawnedBy: "s-gone" })
assert.strictEqual(manager.parentId, "", "a manager has no parent")
assert.strictEqual(workerA.parentId, "s-m")
assert.strictEqual(orphan.parentId, "s-gone")
const tree = M.buildTrees([manager, workerA, workerB, grand, orphan], {})
assert.strictEqual(tree.length, 2, "manager and orphan stay top-level")
assert.deepStrictEqual(tree[0].children.map(r => r.id), ["s-w1", "s-w2"], "children sorted under the parent")
assert.strictEqual(tree[0].children[0].children[0].id, "s-g", "nesting at any depth")
assert.strictEqual(tree[0].descendants, 3)
assert.strictEqual(tree[0].treeCollapsed, true, "folded by default with a count")
const open = M.buildTrees([manager, workerA, workerB, grand, orphan], { [M.subCollapseId(manager)]: false })
assert.strictEqual(open[0].treeCollapsed, false)
assert.strictEqual(open[0].descendants, 3)
// A child's own fold stays closed while an ancestor is open.
const deeper = M.buildTrees([manager, workerA, workerB, grand, orphan],
  { [M.subCollapseId(manager)]: false, [M.subCollapseId(workerA)]: true })
assert.strictEqual(deeper[0].children[0].treeCollapsed, true)
// A loop never hides a row: every link of a cycle is cut and each row
// of it stays top-level.
const cyclic = M.buildTrees([R({ id: "s-x", spawnedBy: "s-y" }), R({ id: "s-y", spawnedBy: "s-x" })], {})
assert.strictEqual(cyclic.length, 2, "a cycle stays flat")
// A member missing from the tree stays listed as its own node.
assert.deepStrictEqual(M.sectionNodes([R({ id: "s-x", spawnedBy: "s-y" }), R({ id: "s-y", spawnedBy: "s-x" })], { byKey: {} }).map(n => n.row.id), ["s-x", "s-y"])
const selfed = M.buildTrees([R({ id: "s-z", spawnedBy: "s-z" })], {})
assert.strictEqual(selfed.length, 1, "a self-parent stays top-level")
// A parent on another host folds under the same session id.
const remote = M.buildTrees([{ ...manager, host: "local", key: "local/s-m" },
  { ...workerA, host: "air", key: "air/s-w1" }], {})
assert.strictEqual(remote.length, 1, "cross-host parent merges")
// A section lists the folded rows inside the parent's group with the depth.
const treeFiltered = M.applyFilters([R({ id: "s-m", name: "manager", activity: "working", group: "Inbox", parentId: "" }),
  R({ id: "s-w1", name: "worker one", activity: "working", spawnedBy: "s-m", group: "Inbox", parentId: "s-m" }),
  R({ id: "s-w2", name: "worker two", activity: "idle", spawnedBy: "s-m", group: "Inbox", parentId: "s-m" }),
  R({ id: "s-g", name: "grandchild", activity: "working", spawnedBy: "s-w1", group: "Inbox", parentId: "s-w1" }),
  R({ id: "s-o", name: "orphan", activity: "working", spawnedBy: "s-gone", group: "Inbox", parentId: "s-gone" })], {})
let treeSecs = M.sections(treeFiltered, "groups", {})
const inbox = treeSecs.find(s => s.name === "Inbox")
assert.deepStrictEqual(inbox.nodes.map(n => n.row.id), ["s-m", "s-o"],
  "a folded group lists the parent rows only")
assert.strictEqual(inbox.nodes[0].collapsed, true, "the parent row carries the fold")
assert.deepStrictEqual(M.flatten(treeSecs).filter(i => i.type === "row").map(i => i.row.id), ["s-m", "s-o"],
  "a folded group navigates the parent rows only")
// Explicitly opened, the parent comes before its children with depths.
const openSecs = M.sections(treeFiltered, "groups",
  { collapsed: { [M.subCollapseId(manager)]: false, [M.subCollapseId(workerA)]: false } })
const openInbox = openSecs.find(s => s.name === "Inbox")
assert.deepStrictEqual(openInbox.nodes.map(n => n.row.id), ["s-m", "s-w1", "s-g", "s-w2", "s-o"], "parent before children")
assert.deepStrictEqual(openInbox.nodes.map(n => n.depth), [0, 1, 2, 1, 0])
// A worker folds under its manager wherever the manager is listed,
// whatever group holds the worker (Android SubSessions.kt:96-132
// `foldSections` runs on the displayed sections after the Needs-you
// lift: `placed` holds the rows of all non-collapsed sections, each
// child shows once under its parent). The manager's section keeps the
// fold; a section the fold emptied is dropped.
const crossRows = [R({ id: "s-m", name: "manager", activity: "working", group: "Inbox" }),
  R({ id: "s-w1", name: "worker one", activity: "working", spawnedBy: "s-m", group: "Deps" }),
  R({ id: "s-w2", name: "worker two", activity: "idle", spawnedBy: "s-m", group: "Deps" })]
const crossFiltered = M.applyFilters(crossRows, {})
const crossSecs = M.sections(crossFiltered, "groups", {})
assert.deepStrictEqual(crossSecs.map(s => s.id), ["group:inbox"],
  "a section the fold emptied is dropped")
const crossInbox = crossSecs.find(s => s.id === "group:inbox")
assert.strictEqual(crossInbox.count, 1, "the header counts the shown rows (Android GroupSections.kt:70 reads the post-fold rows)")
assert.deepStrictEqual(crossInbox.rows.map(r => r.id), ["s-m"],
  "a folded section lists its shown rows only")
assert.deepStrictEqual(crossInbox.nodes.map(n => n.row.id), ["s-m"],
  "a cross-group worker hides under its manager")
assert.strictEqual(crossInbox.nodes[0].collapsed, true, "the parent row carries the fold")
const crossOpen = M.sections(crossFiltered, "groups", { collapsed: { [M.subCollapseId(crossRows[0])]: false } })
const crossOpenInbox = crossOpen.find(s => s.id === "group:inbox")
assert.deepStrictEqual(crossOpenInbox.nodes.map(n => n.row.id), ["s-m", "s-w1", "s-w2"],
  "an opened cross-group parent lists its workers in the manager's section")
assert.deepStrictEqual(crossOpenInbox.nodes.map(n => n.depth), [0, 1, 1])
// A collapsed section can neither host nor receive a fold: the worker
// stays a top-level row in its own section while the manager hides.
const crossCollapsed = M.sections(crossFiltered, "groups", { collapsed: { "group:inbox": true } })
assert.deepStrictEqual(crossCollapsed.find(s => s.id === "group:deps").nodes.map(n => n.row.id), ["s-w1", "s-w2"],
  "a worker whose manager sits in a collapsed section stays in its own place")
// The same fold runs in By state view: a worker folds under its manager
// wherever the manager's state section lists it.
const stateCrossMgr = R({ id: "s-m", name: "manager", group: "Inbox", parentId: "" })
stateCrossMgr.ownerState = "idle"
const stateCrossWrk = R({ id: "s-w", name: "worker", group: "Deps", spawnedBy: "s-m" })
const stateCross = M.sections([stateCrossMgr, stateCrossWrk], "state", {})
assert.deepStrictEqual(stateCross.find(s => s.id === "state:idle").nodes.map(n => n.row.id), ["s-m"],
  "state view folds across groups too")
// H1 case A: a group collapsed in My groups stays open in By state.
const h1a = M.sections([R({ id: "s-a", group: "Deps" }), R({ id: "s-b", group: "Inbox" })],
  "state", { collapsed: { "group:deps": true } })
const h1aWork = h1a.find(s => s.id === "state:working")
assert.deepStrictEqual(h1aWork.nodes.map(n => n.row.id), ["s-a", "s-b"],
  "a group collapsed in the other view hides nothing in By state")
assert.strictEqual(h1aWork.count, 2, "the header counts the shown rows")
// H1 case B: a state section collapsed in By state neither hosts nor
// receives a fold (Android SubSessions.kt:109-110, 129-130).
const h1bMgr = R({ id: "s-m", name: "manager", group: "Inbox", activity: "working" })
const h1bWrk = R({ id: "s-w", name: "worker", group: "Inbox", spawnedBy: "s-m" })
h1bWrk.ownerState = "idle"
const h1b = M.sections([h1bMgr, h1bWrk], "state", { collapsed: { "state:working": true } })
assert.deepStrictEqual(h1b.find(s => s.id === "state:working").nodes.map(n => n.row.id), ["s-m"],
  "a collapsed section keeps its own rows behind the header")
assert.deepStrictEqual(h1b.find(s => s.id === "state:idle").nodes.map(n => n.row.id), ["s-w"],
  "a worker whose manager sits in a collapsed section stays top-level")
// M1 case C: a state section the fold emptied is dropped, like Android
// (SubSessions.kt:132 drops it in every view).
const h1c = M.sections([h1bMgr, h1bWrk], "state", {})
assert.deepStrictEqual(h1c.map(s => s.id), ["state:working"],
  "a state section the fold emptied is dropped")
assert.strictEqual(h1c[0].count, 1, "the kept header counts its shown row")
// A group-less worker has no section of its own: it folds under its
// manager in the manager's group.
const groupless = M.sections(M.applyFilters([R({ id: "s-m", name: "manager", activity: "working", group: "Deps" }),
  R({ id: "s-w", name: "worker", activity: "working", spawnedBy: "s-m", group: null })], {}), "groups", {})
assert.deepStrictEqual(groupless.find(s => s.name === "Deps").nodes.map(n => n.row.id), ["s-m"],
  "a group-less worker folds under its manager")
// An owned group the fold emptied stays with its header and a 0 count:
// the fold hides its rows under a manager of another section, and the
// header counts the shown rows (Android GroupSections.kt:70 reads the
// post-fold rows).
const ownedDrop = M.sections(crossFiltered, "groups", { groups: ["Deps"] })
const ownedDeps = ownedDrop.find(s => s.name === "Deps")
assert.strictEqual(ownedDeps.nodes.length, 0, "the owned section keeps no shown row")
assert.strictEqual(ownedDeps.rows.length, 0, "the owned section lists no shown row")
assert.strictEqual(ownedDeps.count, 0, "a kept emptied section shows 0 (Android GroupSections.kt:70)")
assert.strictEqual(ownedDeps.members, 2, "the kept section keeps its own-member count")
// M1: removal gates on the own-member count, never on the shown count:
// a group whose members all folded away may not be removed on right-click.
const removable = function(sec) { return !!sec && sec.kind === "group" && !sec.inbox && sec.members === 0 }
assert.strictEqual(removable(ownedDeps), false, "right-click refuses a group that still holds sessions")
const removableEmpty = M.sections(crossFiltered, "groups", { groups: ["Empty"] }).find(s => s.name === "Empty")
assert.strictEqual(removableEmpty.members, 0, "an empty owned group has no members")
assert.strictEqual(removable(removableEmpty), true, "right-click removes a truly empty group")
// L3 case 4: a manager with no group lists in Inbox; its worker in
// another group folds under it there, and the emptied group drops.
const noGroupMgr = M.sections(M.applyFilters([R({ id: "s-m", name: "manager", activity: "working", group: null }),
  R({ id: "s-w", name: "worker", activity: "working", spawnedBy: "s-m", group: "Deps" })], {}), "groups", {})
assert.deepStrictEqual(noGroupMgr.map(s => s.id), ["group:inbox"],
  "a section the fold emptied is dropped")
assert.deepStrictEqual(noGroupMgr[0].nodes.map(n => n.row.id), ["s-m"],
  "a group-less manager hosts its worker in Inbox")
assert.strictEqual(noGroupMgr[0].count, 1, "the header counts the shown row")
// L3 case 7: a waiting worker stays lifted in Needs you with its count,
// even when its manager lists in another group.
const waitWrk = R({ id: "s-w", name: "worker", activity: "working", spawnedBy: "s-m", group: "Deps" })
waitWrk.ownerState = "needs"
waitWrk.waitingSince = NOW - 2000 * 1000
const waitMgr = R({ id: "s-m", name: "manager", activity: "working", group: "Inbox" })
const waitCross = M.sections(M.applyFilters([waitMgr, waitWrk], {}), "groups", {})
assert.deepStrictEqual(waitCross[0].nodes.map(n => n.row.id), ["s-w"],
  "a waiting worker stays lifted in Needs you")
assert.strictEqual(waitCross[0].nodes[0].row.descendants, 0, "a lifted leaf annotates 0")
assert.deepStrictEqual(waitCross[1].nodes.map(n => n.row.id), ["s-m"],
  "the manager lists without its waiting worker")
assert.strictEqual(waitCross[1].nodes[0].row.descendants, 0, "a lifted child counts no fold")
// L3 case 9 (state): a collapsed state section keeps its rows behind
// its header; the open section lists the worker top-level.
assert.ok(h1b.find(s => s.id === "state:working").collapsed, "the collapsed header stays")
assert.deepStrictEqual(h1b.find(s => s.id === "state:idle").rows.map(r => r.id), ["s-w"],
  "an open section lists its shown row")
// L3 case 10: a search lists a cross-section pair in its own sections.
const searchCross = M.sections(crossFiltered, "groups", { searchOpen: true })
assert.deepStrictEqual(searchCross.find(s => s.id === "group:inbox").nodes.map(n => n.row.id), ["s-m"],
  "a search keeps the manager in its own section")
assert.deepStrictEqual(searchCross.find(s => s.id === "group:deps").nodes.map(n => n.row.id), ["s-w1", "s-w2"],
  "a search keeps the workers in their own section")
assert.ok(searchCross.every(s => s.nodes.every(n => n.depth === 0)), "a search folds nothing")
// L1: the search copies still read the tree over the same shown rows
// (Android plain() counts tree.children(key), SubSessions.kt:112), so a
// manager keeps its sub-session count while the fold itself stays off.
assert.strictEqual(searchCross.find(s => s.id === "group:inbox").nodes[0].row.descendants, 2,
  "a search keeps the sub-session count")
// L3 case 11: the cues read the cross-section tree (and the full tree
// for Needs you, like Android reads tree.children(key)): the manager
// keeps its visible worker's cues even though the worker lists in
// another group, and a waiting leaf in Needs you annotates 0.
const cueWrk = R({ id: "s-w", name: "worker", activity: "working", spawnedBy: "s-m", group: "Deps" })
const cueMgr = R({ id: "s-m", name: "manager", activity: "working", group: "Inbox" })
const cueSecs = M.sections(M.applyFilters([cueMgr, cueWrk], {}), "groups", {})
const cueNode = cueSecs.find(s => s.id === "group:inbox").nodes[0]
assert.strictEqual(cueNode.row.descendants, 1, "descendants read across sections")
assert.strictEqual(cueNode.row.worstDown, "working", "worstDown reads across sections")
const cueBroke = R({ id: "s-u", name: "broken", runtimeState: "conflict", spawnedBy: "s-m", group: "Deps" })
const cueSecs2 = M.sections(M.applyFilters([cueMgr, cueBroke], {}), "groups", {})
const cueNode2 = cueSecs2.find(s => s.id === "group:inbox").nodes[0]
assert.strictEqual(cueNode2.row.problemDown, 1, "problemDown reads across sections")
assert.strictEqual(cueNode2.row.worstDown, "problem", "a broken worker cues its manager")
const cueWait = R({ id: "s-q", name: "waiting child", activity: "working", spawnedBy: "s-w", group: "Deps" })
cueWait.ownerState = "needs"
cueWait.waitingSince = NOW - 500 * 1000
const cueSecs3 = M.sections(M.applyFilters([cueMgr, cueWrk, cueWait], {}), "groups", {})
assert.strictEqual(cueSecs3[0].nodes.find(n => n.row.id === "s-q").row.descendants, 0, "a lifted leaf annotates 0")
// M2: toggling another fold keeps the stored open of a manager that
// waits in Needs you. The live `sub:` keys cover all rows, Needs you
// included (Android counts Needs you through the same tree).
const m2rows = [R({ id: "s-m", name: "manager", activity: "blocked", group: "Inbox" }),
  R({ id: "s-w", name: "worker", activity: "working", spawnedBy: "s-m", group: "Inbox" }),
  R({ id: "s-o", name: "other", activity: "working", group: "Deps" }),
  R({ id: "s-ow", name: "other worker", activity: "working", spawnedBy: "s-o", group: "Deps" })]
m2rows[0].ownerState = "needs"
const m2target = M.buildTrees(m2rows.filter(r => r.ownerState !== "needs"), {}).find(r => r.id === "s-o")
const m2keys = M.liveSubKeys(M.foldTree(m2rows, {}))
assert.ok(m2keys[M.subCollapseId(m2rows[0])], "a waiting manager is a live fold")
const m2after = M.subOpenMap({ [M.subCollapseId(m2rows[0])]: false }, m2target, true, m2keys)
assert.strictEqual(m2after[M.subCollapseId(m2rows[0])], false, "toggling another fold keeps the waiting manager open")
// H1 invariant: every row of an open section is shown or sits under a
// shown fold; no row is shown twice. Deterministic seed, both views.
function invariantCheck(rows, view, layout) {
  const secs = M.sections(rows, view, layout)
  const rendered = {}
  const folded = {}
  for (const s of secs) {
    if (s.collapsed) continue
    for (const n of s.nodes) {
      rendered[n.row.key] = (rendered[n.row.key] || 0) + 1
      if (n.collapsed) folded[n.row.key] = true
    }
  }
  for (const k in rendered) assert.strictEqual(rendered[k], 1, "no row twice in " + view)
  const secOf = (r) => view === "state" ? "state:" + r.ownerState : "group:" + M.groupOf(r).toLowerCase()
  const byKey = {}
  for (const r of rows) byKey[r.key] = r
  // Same-host lookup first, like buildTrees: an identical session id can
  // list on two targets, each under its own manager.
  const findBy = (host, id) => byKey[host + "/" + id] || byKey["local/" + id] || byKey["air/" + id] || null
  for (const r of rows) {
    if (r.ownerState === "needs") { assert.ok(rendered[r.key], "needs row shown"); continue }
    if ((layout.collapsed || {})[secOf(r)]) continue
    if (rendered[r.key]) continue
    let a = M.parentIdOf(r) || ""
    let reach = false
    const seen = {}
    while (a && !seen[a]) {
      seen[a] = true
      const p = findBy(r.host, a)
      if (!p) break
      if ((layout.collapsed || {})[secOf(p)]) break
      if (p.ownerState === "needs") break
      if (rendered[p.key]) { if (folded[p.key]) { reach = true; break }; break }
      a = M.parentIdOf(p) || ""
    }
    assert.ok(reach, "row hidden without a shown fold in " + view + ": " + r.key)
  }
  for (const s of secs) assert.strictEqual(s.count, s.rows.length, "count equals shown rows: " + s.id)
}
let iseed = 4242
const irnd = (n) => { iseed = (iseed * 1103515245 + 12345) & 0x7fffffff; return iseed % n }
const ipick = (xs) => xs[irnd(xs.length)]
for (let it = 0; it < 60; it++) {
  const n = 2 + irnd(5)
  const irows = []
  for (let i = 0; i < n; i++) {
    const host = ipick(["local", "air"])
    const id = "s" + i
    const parent = irnd(3) === 0 ? "" : ipick(["s0", "s1", "gone", id])
    irows.push({ ...R({ id: id, group: ipick([null, "Inbox", "Deps", "Rel"]) }), host: host, key: host + "/" + id,
      ownerState: ipick(["working", "idle", "problem", "needs", "nostate"]), parentId: parent,
      spawnedBy: parent || undefined, updatedAt: 1000 - irnd(50) })
  }
  const ilayout = { collapsed: {} }
  for (const g of ["inbox", "deps", "rel"]) if (irnd(5) === 0) ilayout.collapsed["group:" + g] = true
  for (const s of ["working", "idle", "problem", "nostate"]) if (irnd(5) === 0) ilayout.collapsed["state:" + s] = true
  for (const r of irows) { const v = irnd(3); if (v === 0) ilayout.collapsed[M.subCollapseId(r)] = false }
  invariantCheck(irows, "groups", ilayout)
  invariantCheck(irows, "state", ilayout)
}
// Needs you never folds (Android folds group sections only): every waiting
// session is its own depth-0 row in waiting order, with its sub-session
// count as an annotation. A worker that waited longest comes first even
// when its manager waits too.
const needy = R({ id: "s-n", name: "need", activity: "blocked" })
needy.waitingSince = NOW - 100 * 1000
const needyChild = R({ id: "s-nc", name: "need child", activity: "blocked", spawnedBy: "s-n" })
needyChild.waitingSince = NOW - 3000 * 1000
const needSolo = R({ id: "s-nx", name: "need solo", activity: "blocked" })
needSolo.waitingSince = NOW - 1000 * 1000
const other = R({ id: "s-r", name: "other", activity: "working" })
const needFiltered = M.applyFilters([other, needy, needyChild, needSolo], {})
const needSecs = M.sections(needFiltered, "groups", {})
assert.strictEqual(needSecs[0].id, "needs-you")
assert.deepStrictEqual(needSecs[0].nodes.map(n => n.row.id), ["s-nc", "s-nx", "s-n"],
  "Needs you lists every waiting row flat in waiting order")
assert.deepStrictEqual(needSecs[0].nodes.map(n => n.depth), [0, 0, 0], "Needs you has no nesting")
assert.deepStrictEqual(M.flatten(needSecs).filter(i => i.type === "row" && i.section.kind === "needs").map(i => i.row.id),
  ["s-nc", "s-nx", "s-n"], "flatten keeps the waiting order")
assert.strictEqual(needSecs[0].nodes[0].collapsed, false, "Needs you carries no fold")
// A waiting manager counts its waiting child from the full tree, like
// Android reads tree.children(key).
assert.strictEqual(needSecs[0].nodes.find(n => n.row.id === "s-n").row.descendants, 1)
// A waiting worker with its own waiting child annotates it too.
const needGrand = R({ id: "s-ng", name: "need grandchild", activity: "blocked", spawnedBy: "s-nc" })
needGrand.waitingSince = NOW - 4000 * 1000
const needNested = M.sections(M.applyFilters([needy, needyChild, needGrand], {}), "groups", {})
assert.deepStrictEqual(needNested[0].nodes.map(n => n.row.id), ["s-ng", "s-nc", "s-n"],
  "nested waiting rows stay flat in waiting order")
assert.strictEqual(needNested[0].nodes.find(n => n.row.id === "s-nc").row.descendants, 1,
  "a waiting worker counts its own waiting child")
// A grandchild's attention reaches the folded manager through the middle.
assert.strictEqual(deeper[0].worstDown, deeper[0].children[0].worstDown,
  "a middle row hands the subtree attention up")
// subOpenMap stores the explicit open; toggling back folds again.
// Stale `sub:` entries of vanished sessions are forgotten, while the
// union of the live section keys keeps a Needs-you copy's fold too: the
// same `sub:` key is live in both sections and stays stored either way.
assert.deepStrictEqual(M.subOpenMap({}, manager, true), { [M.subCollapseId(manager)]: false })
assert.deepStrictEqual(M.subOpenMap({ [M.subCollapseId(manager)]: false }, manager, false), { [M.subCollapseId(manager)]: true })
function liveUnion(lists) {
  var perSection = {}
  for (var li = 0; li < lists.length; li++) {
    var keys = M.liveSubKeys(M.buildTrees(lists[li], {}))
    for (var k in keys) perSection[k] = true
  }
  return perSection
}
const pruned = M.subOpenMap({ "group:deps": true, [M.subCollapseId(manager)]: true }, manager, false,
  liveUnion([[manager]]))
assert.deepStrictEqual(pruned, { "group:deps": true, [M.subCollapseId(manager)]: true })
const prunedGone = M.subOpenMap({ "group:deps": true, "sub:gone/s-x": true }, manager, false,
  liveUnion([[manager]]))
assert.deepStrictEqual(prunedGone, { "group:deps": true, [M.subCollapseId(manager)]: true },
  "stale sub folds of vanished sessions are forgotten")
// The top-level sort follows the section: Needs you keeps the oldest wait
// first in the nodes and the flattened rows, not in `rows` only.
const oldWait = R({ id: "s-old", name: "old", activity: "blocked", updatedAt: ago(10) })
oldWait.waitingSince = NOW - 3000 * 1000
const newWait = R({ id: "s-new", name: "new", activity: "blocked", updatedAt: ago(5000) })
newWait.waitingSince = NOW - 100 * 1000
const waitSecs = M.sections(M.applyFilters([newWait, oldWait], {}), "groups", {})
assert.deepStrictEqual(waitSecs[0].nodes.map(n => n.row.id), ["s-old", "s-new"], "nodes keep the wait order")
assert.deepStrictEqual(M.flatten(waitSecs).filter(i => i.type === "row").map(i => i.row.id), ["s-old", "s-new"])
// A row whose session id appears on two targets renders twice; each copy
// folds under its own manager.
const dupA = { ...manager, host: "local", key: "local/s-m" }
const dupB = { ...manager, host: "air", key: "air/s-m" }
const dupWa = { ...workerA, host: "local", key: "local/s-w1", parentId: "s-m" }
const dupWb = { ...workerA, host: "air", key: "air/s-w1", parentId: "s-m" }
const dupTree = M.buildTrees([dupA, dupB, dupWa, dupWb], {})
assert.strictEqual(dupTree.length, 2, "both copies of a duplicated id render")
assert.ok(dupTree.every(t => t.children.length === 1 && t.children[0].host === t.host),
  "each copy folds under its own host's manager")
// A tail into a cycle attaches normally in either input order: only the
// loop links stay flat, cut at the first index of the repeated row.
const tailRows = [R({ id: "s-a", spawnedBy: "s-c" }), R({ id: "s-b", spawnedBy: "s-c" }),
  R({ id: "s-c", spawnedBy: "s-a" }), R({ id: "s-d", spawnedBy: "s-a" })]
for (const rows of [tailRows, tailRows.slice().reverse()]) {
  const tail = M.buildTrees(rows, {})
  assert.deepStrictEqual(tail.map(r => r.id).sort(), ["s-a", "s-c"], "the cycle stays flat")
  assert.deepStrictEqual(tail.find(r => r.id === "s-a").children.map(c => c.id), ["s-d"], "a tail into the cycle attaches")
  assert.deepStrictEqual(tail.find(r => r.id === "s-c").children.map(c => c.id), ["s-b"], "a tail into the cycle attaches")
}
// A search disables the fold (Android passes fold=false while the query
// is not blank, SubSessions.kt:125): every hit stays a top-level row in
// its own section, sorted like the section list.
const searchSecs = M.sections(treeFiltered, "groups", { searchOpen: true })
assert.deepStrictEqual(searchSecs.find(s => s.name === "Inbox").nodes.map(n => n.row.id),
  ["s-g", "s-m", "s-o", "s-w1", "s-w2"], "a query lists every match in its own place")
assert.deepStrictEqual(searchSecs.find(s => s.name === "Inbox").nodes.map(n => n.depth),
  [0, 0, 0, 0, 0], "a query folds nothing")
// A folded parent carries the attention of its subtree.
assert.strictEqual(tree[0].worstDown, "working")
const worry = M.buildTrees([R({ id: "s-p", name: "boss", activity: "working" }),
  R({ id: "s-q", name: "helper", activity: "blocked", spawnedBy: "s-p" })], {})
assert.strictEqual(worry[0].worstDown, "needs")
assert.strictEqual(worry[0].needsDown, 1)
const broke = M.buildTrees([R({ id: "s-p", name: "boss", activity: "working" }),
  R({ id: "s-u", name: "ok", activity: "working", runtimeState: "conflict", spawnedBy: "s-p" })], {})
assert.strictEqual(broke[0].worstDown, "problem")
assert.strictEqual(broke[0].problemDown, 1)

// groups
assert.strictEqual(M.groupOf(S({ group: null })), "Inbox")
assert.strictEqual(M.groupOf(S({ group: "Dependencies" })), "Dependencies")
assert.strictEqual(M.groupOf(S({ group: "  " })), "Inbox", "rejected name falls back to Inbox")
assert.ok(!M.checkGroupName("a‮b").ok)
assert.ok(!M.checkGroupName("x".repeat(65)).ok)

// rows, sections, filters
const hosts = [
  { target: "local", label: "workstation", reachable: true, notifications: [], sessions: [
    S({ id: "s-a", name: "fix-flaky", activity: "working", group: "Deps", work: { provider: "github", kind: "pr", id: "388", url: "https://github.com/x/y/pull/388" } }),
    S({ id: "s-b", name: "docs", updatedAt: ago(7200) }),
    S({ id: "s-c", name: "old", state: "stopped", runtimeState: "terminal" }),
    S({ id: "bad id", name: "x" }),
  ] },
  { target: "air", label: "laptop", reachable: true, sessions: [
    S({ id: "s-d", name: "review-pr", activity: "working", work: { url: "javascript:alert(1)" } }),
    S({ id: "s-e", name: "blocked-one", activity: "blocked", updatedAt: ago(100) }),
  ], notifications: [{ id: "n1", sessionId: "s-d", kind: "approval_required", createdAt: ago(900) }] },
  { target: "gone", label: "gone", reachable: false, sessions: [S({ id: "s-f", activity: "working" })], notifications: [] },
]
clocks = M.trackClocks(null, hosts.flatMap(h => h.sessions.map(s => ({ ...s, host: h.target }))), NOW)
const rows = M.buildRows(hosts, clocks, NOW, T)
assert.strictEqual(rows.length, 6, "invalid id dropped")
const byId = Object.fromEntries(rows.map(r => [r.id, r]))
assert.strictEqual(byId["s-a"].badge, "GH PR #388")
assert.strictEqual(byId["s-a"].workUrl, "https://github.com/x/y/pull/388")
assert.strictEqual(byId["s-d"].workUrl, "", "unsafe url dropped")
assert.strictEqual(byId["s-d"].ownerState, "needs", "unread notification → needs owner")
assert.strictEqual(byId["s-d"].target, "air/s-d")
assert.strictEqual(byId["s-a"].target, "s-a")
assert.strictEqual(byId["s-b"].ownerState, "idle")
assert.strictEqual(byId["s-f"].stale, true)

let visible = M.applyFilters(rows, {})
assert.ok(!visible.some(r => r.ownerState === "ended"), "ended hidden by default")
assert.ok(M.applyFilters(rows, { states: ["ended"] }).every(r => r.ownerState === "ended"))
assert.deepStrictEqual(M.applyFilters(rows, { host: "air" }).map(r => r.id).sort(), ["s-d", "s-e"])
assert.deepStrictEqual(M.applyFilters(rows, { query: "flaky" }).map(r => r.id), ["s-a"])
assert.deepStrictEqual(M.applyFilters(rows, { query: "GH PR" }).map(r => r.id), ["s-a"])

let secs = M.sections(visible, "groups", { groups: ["Empty one"], collapsed: { "group:deps": true } })
assert.strictEqual(secs[0].id, "needs-you")
assert.deepStrictEqual(secs[0].rows.map(r => r.id), ["s-d", "s-e"], "oldest wait first")
assert.deepStrictEqual(secs.map(s => s.name), ["", "Inbox", "Empty one", "Deps"],
  "a collapsed section keeps its header; owned groups stay even when empty")
assert.strictEqual(secs.find(s => s.name === "Empty one").count, 0, "a group with no rows of its own shows 0")
const flat = M.flatten(secs)
assert.ok(!flat.some(i => i.type === "row" && i.row.id === "s-a"), "collapsed group rows hide behind the header")

secs = M.sections(visible, "state", {})
assert.deepStrictEqual(secs.map(s => s.id), ["needs-you", "state:working", "state:idle"])

// bar badge
let sum = M.summary(rows, true, 2)
assert.strictEqual(sum.state, "needs"); assert.strictEqual(sum.needs, 2); assert.strictEqual(sum.working, 1, "stale rows not counted")
assert.strictEqual(M.summary([], true, 0).state, "offline")
assert.strictEqual(M.summary([], false, 0).state, "missing")
assert.strictEqual(M.summary([], true, 1).state, "empty")

// attention transitions
assert.deepStrictEqual(M.newAttention(null, rows), [])
const idx = M.stateIndex(rows)
assert.deepStrictEqual(M.newAttention(idx, rows), [])
const later = rows.map(r => r.id === "s-b" ? { ...r, ownerState: "needs" } : r)
assert.deepStrictEqual(M.newAttention(idx, later).map(r => r.id), ["s-b"])

// pickers
const pr = M.projects(rows.map((r, i) => ({ ...r, project: ["b", "a", "c", "a", "", "b"][i] })), ["c", "zzz"])
assert.deepStrictEqual(pr, { recent: ["c"], all: ["a", "b", "c"] })
assert.deepStrictEqual(M.pushRecent(["a", "b", "c"], "b", 3), ["b", "a", "c"])
assert.ok(M.validTarget("air/s-d") && !M.validTarget("a b/s-d") && !M.validTarget("-x"))

// fuzzy search
assert.strictEqual(M.fuzzyScore("xyz", "pohunek"), -1)
assert.ok(M.fuzzyScore("phk", "pohunek") >= 0, "subsequence matches")
const projs = ["means-of-compute", "pohunek-companion", "pohunek", "pohunek-companion-android", "helix", "media-manager"].map(l => ({ label: l }))
assert.strictEqual(M.fuzzyFilter(projs, "pohunek")[0].label, "pohunek", "exact match first")
assert.strictEqual(M.fuzzyFilter(projs, "pca")[0].label, "pohunek-companion-android", "word starts")
assert.strictEqual(M.fuzzyFilter(projs, "mm")[0].label, "media-manager")
assert.deepStrictEqual(M.fuzzyFilter(projs, "").map(p => p.label), projs.map(p => p.label), "empty query keeps order")
assert.strictEqual(M.fuzzyFilter(projs, "comp", 2).length, 2, "limit")
assert.strictEqual(M.fuzzyFilter(projs, "zz").length, 0)

// Get started card: missing, ready, running, done, dismissed
const card = (o) => M.onboardingCard({ installed: true, recordPresent: false, dismissed: false, again: false, rows: [], ...o })
const onboardRow = (o) => ({ host: "local", target: "s-on", stale: false, ownerState: "working", onboardMode: "guided",
  onboardState: "", updatedAt: 1, ...o })
assert.strictEqual(card({ installed: false, dismissed: true, recordPresent: true }).state, "missing", "no pohunek wins")
assert.deepStrictEqual(card({}), { state: "ready", target: "" })
assert.deepStrictEqual(card({ rows: [onboardRow()] }), { state: "running", target: "s-on" })
assert.strictEqual(card({ rows: [onboardRow()], dismissed: true, recordPresent: true }).state, "running", "running wins over dismissed and done")
assert.strictEqual(card({ recordPresent: true }).state, "done")
assert.strictEqual(card({ dismissed: true }).state, "dismissed")
assert.strictEqual(card({ dismissed: true, recordPresent: true }).state, "dismissed")
assert.strictEqual(card({ dismissed: true, recordPresent: true, again: true }).state, "ready", "Run onboarding again shows the card")
assert.strictEqual(card({ recordPresent: true, rows: [onboardRow({ ownerState: "ended" })] }).state, "done", "an ended session is not running")
assert.strictEqual(card({ rows: [onboardRow({ onboardState: "done" })] }).state, "ready", "the agent marked it done")
assert.strictEqual(card({ rows: [onboardRow({ host: "laptop", target: "laptop/s-on" })] }).state, "ready", "only this machine counts")
assert.strictEqual(card({ rows: [onboardRow({ stale: true })] }).state, "ready", "a stale row is not running")
assert.strictEqual(card({ rows: [onboardRow({ onboardMode: "" })] }).state, "ready", "no onboard.mode, no onboard session")
assert.strictEqual(card({ rows: [onboardRow({ target: "s-old" }), onboardRow({ target: "s-new", updatedAt: 9 })] }).target, "s-new", "newest wins")
const onboardRows = M.buildRows([{ target: "local", label: "w", reachable: true, notifications: [],
  sessions: [S({ id: "s-on", onboardMode: "guided", onboardState: "" })] }], { idle: {}, needs: {} }, NOW, T)
assert.deepStrictEqual(card({ rows: onboardRows }), { state: "running", target: "s-on" }, "rows carry onboard.mode from fetch.py")

// an interrupted run: the newest onboard row was lost or failed, not finished
const endedRow = (o) => onboardRow({ ownerState: "ended", ...o })
assert.deepStrictEqual(card({ recordPresent: true, rows: [endedRow({ runtimeState: "lost", resumable: true })] }),
  { state: "interrupted", target: "s-on", resumable: true }, "a lost run is interrupted")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ state: "failed" })] }).state, "interrupted", "a failed run is interrupted")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ runtimeState: "lost" })] }).resumable, false, "no native session: nothing to resume")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ state: "stopped" })] }).state, "done", "stopped normally is finished")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ state: "done" })] }).state, "done", "done normally is finished")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ runtimeState: "lost", onboardState: "done" })] }).state, "done", "marked done before it was lost")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ runtimeState: "lost", updatedAt: 1 }), endedRow({ state: "stopped", target: "s-new", updatedAt: 9 })] }).state, "done", "only the newest row decides")
assert.strictEqual(card({ rows: [endedRow({ runtimeState: "lost" })] }).state, "ready", "no record: never launched or undone")
assert.strictEqual(card({ recordPresent: true, dismissed: true, rows: [endedRow({ runtimeState: "lost" })] }).state, "dismissed", "Not now hides an interrupted card")
assert.strictEqual(card({ recordPresent: true, again: true, rows: [endedRow({ runtimeState: "lost" })] }).state, "ready", "Run onboarding again")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ runtimeState: "lost", host: "laptop" })] }).state, "done", "another machine's row is ignored")
assert.strictEqual(card({ recordPresent: true, rows: [endedRow({ runtimeState: "lost" }), onboardRow({ target: "s-live" })] }).state, "running", "a live run wins over a lost one")

// Automatic mode's required core version comes from tools/onboard.versions
assert.strictEqual(M.onboardRequirement('MIN_VERSION="0.42.0"\nAUTO_VERSION="0.43.0"\nPROFILE_RM_VERSION="0.43.0"\n'), "0.43.0")
assert.strictEqual(M.onboardRequirement('AUTO_VERSION="x"'), "")
assert.strictEqual(M.onboardRequirement(""), "")
const shipped = fs.readFileSync(path.join(__dirname, "..", "tools", "onboard.versions"), "utf8")
assert.match(M.onboardRequirement(shipped), /^\d+\.\d+\.\d+$/, "the shipped file carries AUTO_VERSION")

// session new --input-stdin timeout: only the 0.44 blocked wording is special
const blockedMsg = "the agent waits on a dialog that needs an answer (last activity: blocked); nothing was sent and the session was not kept, start the session without --input, answer the agent's dialog in it (`pohunek attach <session-id>`) and then send the input"
const slowMsg = "agent did not show an editable prompt within 8000 ms (last activity: working); nothing was sent, raise input.initial_startup_grace_ms if the agent starts slowly"
assert.strictEqual(M.newSessionFailure({ code: "session_input_not_ready", msg: blockedMsg }), "blocked_dialog")
assert.strictEqual(M.newSessionFailure({ code: "session_input_not_ready", msg: slowMsg }), "plain", "slow start keeps the plain error")
assert.strictEqual(M.newSessionFailure({ code: "session_input_not_ready", msg: slowMsg.replace("working", "blocked") }), "plain", "pre-0.44 blocked wording (startup-grace hint) is plain")
assert.strictEqual(M.newSessionFailure({ code: "session_input_stalled", msg: blockedMsg }), "plain", "other code")
assert.strictEqual(M.newSessionFailure({ code: "session_input_not_ready" }), "plain", "no message")
assert.strictEqual(M.newSessionFailure(null), "plain")

// a record counts only once it names the session it started
assert.strictEqual(M.onboardingRecordLaunched('{"schema":1,"run_id":"ab","session_id":"s-01J"}'), true)
assert.strictEqual(M.onboardingRecordLaunched('{"schema":1,"run_id":"ab"}'), false, "launch failed: no session_id")
assert.strictEqual(M.onboardingRecordLaunched('{"schema":1,"session_id":"bad id"}'), false)
assert.strictEqual(M.onboardingRecordLaunched('{"schema":2,"session_id":"s-01J"}'), false, "unknown schema")
assert.strictEqual(M.onboardingRecordLaunched("not json"), false)
assert.strictEqual(M.onboardingRecordLaunched(""), false)
// Undo onboarding: an undone run brings the card back to ready.
const undone = '{"schema":1,"run_id":"ab","session_id":"s-01J","undone_at":"2026-11-15T10:00:00Z"}'
assert.strictEqual(M.onboardingRecordLaunched(undone), false, "an undone run is not done")
assert.strictEqual(card({ recordPresent: M.onboardingRecordLaunched(undone) }).state, "ready", "done -> ready after Undo")
assert.strictEqual(card({ recordPresent: M.onboardingRecordLaunched('{"schema":1,"session_id":"s-01J","undone_at":null}') }).state, "done")

// agent picker of the card
assert.deepStrictEqual(M.onboardAgents({ runtimes: [
  { agent: "claude", agent_base: "claude", available: true, supported: true },
  { agent: "codex", agent_base: "codex", available: true },
  { agent: "shell", agent_base: "shell", available: true },
  { agent: "work-sh", agent_base: "shell", available: true },
  { agent: "pi", agent_base: "pi", available: false },
  { agent: "old-claude", agent_base: "claude", available: true, supported: false },
  { agent: "bad id", available: true },
  { agent: "codex", available: true } ] }), ["codex", "claude"], "available, supported, not shell, ranked")
assert.deepStrictEqual(M.onboardAgents(null), [])
assert.deepStrictEqual(M.onboardAgents({ runtimes: [{ agent: "zed", available: true }, { agent: "hermes", available: true },
  { agent: "alpha", available: true }] }), ["hermes", "alpha", "zed"])
assert.deepStrictEqual(M.onboardAgents({ runtimes: [{ agent: "claude", agent_base: "claude", available: true },
  { agent: "pohunek-onboard", agent_base: "claude", available: true, supported: true }] }), ["claude"],
  "the automatic-mode profile never runs onboarding itself")

// Managers (board): ids, URL, inert fields and the answer values.
assert.strictEqual(M.validBoardUrl("http://127.0.0.1:8791"), true)
assert.strictEqual(M.validBoardUrl("http://localhost:8791/"), true)
assert.strictEqual(M.validBoardUrl("https://[::1]:9443"), true)
assert.strictEqual(M.validBoardUrl("http://127.0.0.1:8791/#question=q-1"), false, "no deep link in the base URL")
assert.strictEqual(M.validBoardUrl("http://example.com:8791"), false, "loopback only")
assert.strictEqual(M.validBoardUrl("http://user:pw@127.0.0.1:8791"), false, "no credentials")
assert.strictEqual(M.validBoardUrl("http://127.0.0.1"), false, "a port is required")
assert.strictEqual(M.validBoardUrl("http://127.0.0.1:99999"), false)
assert.strictEqual(M.boardBase("http://127.0.0.1:8791/"), "http://127.0.0.1:8791")
assert.strictEqual(M.boardIdOk("question", "q-1a"), true)
assert.strictEqual(M.boardIdOk("request", "rq-2b"), true)
assert.strictEqual(M.boardIdOk("run", "x-3c"), true)
assert.strictEqual(M.boardIdOk("backlog", "b-4d"), true)
for (const pair of [["question", "q-1A"], ["request", "r-2b"], ["question", "q-"], ["run", "x-zz"], ["question", "q-1&x=y"], ["question", "q-1 2"]])
  assert.strictEqual(M.boardIdOk(pair[0], pair[1]), false, pair[1])
const board = { state: "ok", url: "http://127.0.0.1:8791", items: [
  { type: "question", id: "q-1a", order: 2, title: "Ship?", detail: "pohunek", body: "<b>bold</b>", bodyClipped: true, grantScope: "", fields: [
    { name: "lane", label: "Lane", required: true, type: "choice", multiple: false,
      options: [{ value: "hold", label: "Hold" }, { value: "full", label: "Full", note: "all" }], recommended: "full", why: "because" },
    { name: "confirm", type: "boolean", required: true },
    { name: "name", type: "text", required: false, multiline: false, maxLength: 40 },
    { name: "__proto__", type: "boolean" } ] },
  { type: "question", id: "q-2b", order: 1, fields: [{ name: "n", type: "number" }] },
  { type: "question", id: "q-6f", order: 7, grantScope: "repo.push", fields: [{ name: "ok", type: "boolean" }] },
  { type: "request", id: "rq-3c", order: 3, title: "Review" },
  { type: "run", id: "x-4d", order: 4, title: "Nightly" },
  { type: "backlog", id: "b-5e", order: 5, title: "Later" },
  { type: "question", id: "Q-BAD", order: 6 } ] }
const brows = M.boardRows(board)
assert.deepStrictEqual(brows.map(r => r.id), ["q-2b", "q-1a", "rq-3c", "x-4d", "b-5e", "q-6f"], "sorted, malformed id dropped")
const q1 = brows.find(r => r.id === "q-1a")
assert.strictEqual(q1.answerable, true)
assert.strictEqual(q1.fields.length, 3, "unsafe field name dropped")
assert.strictEqual(q1.fields[0].recommended, 1, "recommended option by value")
assert.strictEqual(q1.bodyClipped, true, "a clipped body is carried from the snapshot JSON")
assert.strictEqual(brows.find(r => r.id === "q-2b").bodyClipped, false)
assert.strictEqual(brows.find(r => r.id === "q-2b").answerable, false, "number is not answerable")
assert.strictEqual(brows.find(r => r.id === "q-6f").answerable, false, "a grant stays on the board")
assert.strictEqual(brows.find(r => r.id === "rq-3c").answerable, false)
const partial = M.boardRows({ state: "ok", url: "http://127.0.0.1:8791", items: [
  { type: "question", id: "q-7a", order: 1, fieldsComplete: false, fields: [{ name: "ok", type: "boolean" }] }] })
assert.strictEqual(partial[0].fields.length, 1, "the field it could read survives")
assert.strictEqual(partial[0].answerable, false, "a form whose field was dropped stays on the board")
const choiceRows = (fields) => M.boardRows({ state: "ok", url: "http://127.0.0.1:8791", items: [
  { type: "question", id: "q-8a", order: 1, fieldsComplete: true, fields: fields }] })[0]
const longValue = "stop-" + "x".repeat(245)
const wideChoice = choiceRows([{ name: "lane", type: "choice", options: [
  { value: "hold", label: "Hold" }, { value: "full", label: "Full" }, { value: longValue, label: "Stop" }] }])
assert.strictEqual(wideChoice.fields[0].type, "choice", "a 250-character option value is read")
assert.strictEqual(wideChoice.fields[0].options.length, 3, "with every option the board sent")
assert.strictEqual(wideChoice.answerable, true)
assert.deepStrictEqual(M.boardValues(wideChoice, { lane: 2 }).values, { lane: longValue }, "the long option is sent exactly")
const droppedChoice = choiceRows([{ name: "lane", type: "choice", options: [
  { value: "ok", label: "Okay" }, { value: "a\nb", label: "Newline" }] }])
assert.strictEqual(droppedChoice.fields[0].type, "unsupported", "a choice with an unreadable option stays on the board")
assert.strictEqual(droppedChoice.answerable, false)
assert.strictEqual(choiceRows([{ name: "lane", type: "choice",
  options: Array.from({ length: 65 }, (_, n) => ({ value: "v" + n, label: "V" + n })) }]).answerable, false,
  "a list longer than the panel reads stays on the board")
assert.strictEqual(choiceRows([{ name: "lane", type: "choice", options: [{ value: "x".repeat(600), label: "Long" }] }]).answerable,
  false, "an option past the board's own limit stays on the board")
// A row crossing a QML delegate's `entry` property arrives as a QVariantList,
// not a JS array. It must still preselect the board's recommendation.
const asList = (list) => { const out = { length: list.length }; list.forEach((v, n) => { out[n] = v }); return out }
const crossed = choiceRows([{ name: "lane", type: "choice", recommended: "b", options: [{ value: "a", label: "A" },
  { value: "b", label: "B" }] }])
assert.strictEqual(asList(crossed.fields) instanceof Array, false)
const crossedRow = Object.assign({}, crossed, { fields: asList(crossed.fields) })
crossedRow.fields[0].options = asList(crossedRow.fields[0].options)
assert.deepStrictEqual(M.boardInputs(crossedRow), { lane: 1 }, "a crossed row still preselects the recommendation")
assert.deepStrictEqual(M.boardValues(crossedRow, M.boardInputs(crossedRow)).values, { lane: "b" })
assert.deepStrictEqual(M.boardInputs(q1), { lane: 1 })
assert.deepStrictEqual(M.boardValues(q1, { lane: 1, confirm: true, name: "Ok" }), { ok: true, values: { lane: "full", confirm: true, name: "Ok" } })
assert.deepStrictEqual(M.boardValues(q1, { lane: 0, confirm: false, name: "" }).values, { lane: "hold", confirm: false }, "No is sent, empty optional text omitted")
assert.strictEqual(M.boardValues(q1, { lane: 1 }).ok, false, "required confirm unfilled")
assert.strictEqual(M.boardValues(q1, { lane: 1, confirm: true, name: "a\nb" }).reason, "invalid")
assert.strictEqual(M.boardValues(q1, { lane: 1, confirm: true, name: "x".repeat(41) }).reason, "invalid")
assert.strictEqual(M.boardValues(q1, { lane: 9, confirm: true }).reason, "invalid")
assert.strictEqual(M.boardValues(q1, { lane: "1", confirm: true }).reason, "invalid", "a choice is an index, not a string")
assert.strictEqual(M.boardValues({ answerable: false, fields: [] }, {}).ok, false)
const bsec = M.boardSection({ state: "ok", url: "http://127.0.0.1:8791/", rows: brows, readAt: 100, more: 2 })
assert.strictEqual(bsec.kind, "board")
assert.strictEqual(bsec.count, 6)
assert.strictEqual(bsec.url, "http://127.0.0.1:8791")
assert.strictEqual(bsec.stale, false)
assert.strictEqual(M.boardSection({ state: "unreachable", rows: brows, readAt: 100 }).stale, true)
assert.strictEqual(M.boardSection({ state: "ok", rows: [] }), null, "an empty board hides the section")
// A read that failed or dropped every row must not look like an empty board.
const boardError = M.boardSection({ state: "error", rows: [], readAt: 0, dropped: 0,
  error: "invalid_envelope", message: "" })
assert.notStrictEqual(boardError, null, "a broken read keeps the Managers header")
assert.strictEqual(boardError.stale, true)
assert.strictEqual(boardError.count, 0)
assert.strictEqual(boardError.error, "invalid_envelope")
const boardGone = M.boardSection({ state: "unreachable", rows: [], readAt: 0, dropped: 0,
  error: "timeout", message: "hofmistr did not answer" })
assert.notStrictEqual(boardGone, null, "an unreachable board with no rows keeps the header")
assert.strictEqual(boardGone.stale, true)
assert.strictEqual(boardGone.message, "hofmistr did not answer")
const boardAllDropped = M.boardSection({ state: "ok", rows: [], dropped: 3, error: "", message: "" })
assert.notStrictEqual(boardAllDropped, null, "a read whose rows all failed validation keeps the header")
assert.strictEqual(boardAllDropped.dropped, 3)
assert.strictEqual(boardAllDropped.stale, false)
assert.strictEqual(M.boardSection({ state: "ok", rows: [], dropped: 0 }), null, "a clear board hides the section")
assert.strictEqual(M.boardSection({ state: "missing", rows: [], dropped: 0 }), null, "a missing hofmistr hides it")
assert.strictEqual(M.boardSection({ state: "unauthorized", rows: [], dropped: 0 }), null, "another user's board hides it")
assert.strictEqual(M.boardDropped({ dropped: 2, items: [{}, {}, {}] }, [{}]), 4,
  "fetch.py's drops plus the rows this build could not read")
assert.strictEqual(M.boardDropped({}, []), 0)
assert.strictEqual(M.boardDropped(null, []), 0)
assert.deepStrictEqual(M.withBoard([{ kind: "needs" }, { kind: "group" }], bsec).map(s => s.kind), ["needs", "board", "group"])
assert.deepStrictEqual(M.withBoard([{ kind: "group" }], bsec).map(s => s.kind), ["board", "group"])
assert.deepStrictEqual(M.withBoard([{ kind: "group" }], null).map(s => s.kind), ["group"])
assert.strictEqual(M.utf8Hex("OK"), "4f4b")
assert.strictEqual(M.utf8Hex("ě"), "c49b")
assert.strictEqual(M.utf8Hex("😀"), "f09f9880")
assert.strictEqual(M.utf8Hex("\ud800"), "efbfbd", "a lone surrogate becomes U+FFFD")

// Optional: a real fetch.py snapshot must build without throwing.
if (process.argv[2]) {
  const snap = JSON.parse(fs.readFileSync(process.argv[2], "utf8"))
  const now = Date.now()
  const c = M.trackClocks(null, snap.hosts.flatMap(h => h.sessions), now)
  const r = M.buildRows(snap.hosts, c, now, T)
  const s = M.sections(M.applyFilters(r, {}), "groups", {})
  console.log("snapshot:", r.length, "rows,", s.map(x => `${x.name || x.id}:${x.count}`).join(" "), JSON.stringify(M.summary(r, true, 4)))
}
console.log("model: all checks passed")
