import Quickshell
import QtQuick
import qs.Commons as Commons

// Drives the real Panel.qml, Service.qml and Model.js offscreen: it must load,
// turn a fetch.py snapshot into the Needs-you / groups list, and walk its
// sheets and pages without a QML error. No daemon is contacted: the command
// is `false` and the snapshot is handed in directly.
ShellRoot {
  Item {
    id: harness
    width: 600; height: 800
    property int failures: 0
    function check(name, got, want) {
      if (String(got) === String(want)) console.log("  ok   " + name)
      else { failures++; console.log("  FAIL " + name + ": got " + JSON.stringify(got) + ", wanted " + JSON.stringify(want)) }
    }

    BarPanel {
      id: barPanel
      bar: null
      settings: ({ command: "false", discover: false, refreshIntervalSec: 600, desktopNotifications: false })
    }

    function iso(secondsAgo) { return new Date(Date.now() - secondsAgo * 1000).toISOString() }
    function session(id, extra) {
      var s = { id: id, name: id, agent: "claude", profile: "cc", state: "running", activity: "working",
                runtimeState: "live", subagentsRunning: 0, backgroundRunning: 0, cwd: "/w/" + id, project: "app",
                branch: "", group: null, work: {}, resumable: false, updatedAt: iso(30), createdAt: iso(600) }
      for (var k in extra) s[k] = extra[k]
      return s
    }

    Timer {
      interval: 1500
      running: true
      // One pass: the scenario asserts on the state it builds itself, so a
      // second pass would count every check twice and judge a panel the first
      // pass left open.
      repeat: false
      onTriggered: harness.run()
    }

    function run() {
      var svc = barPanel.service
      svc.applySnapshot(JSON.stringify({ installed: true, hosts: [
        { target: "local", label: "workstation", local: true, reachable: true, notifications: [], sessions: [
          session("s-a1", { group: "Deps", work: { provider: "github", kind: "pr", id: "12", url: "https://github.com/a/b/pull/12" } }),
          session("s-a1w", { group: "Inbox", activity: "working", spawned_by: { session_id: "s-a1", daemon_id: "d-1" }, updatedAt: iso(20) }),
          session("s-a1o", { group: "Deps", activity: "working", spawned_by: "s-gone", updatedAt: iso(10) }),
          session("s-a1x", { activity: "working", spawned_by: "s-gone", updatedAt: iso(5) }),
          session("s-a2", { activity: "idle", updatedAt: iso(4000) }),
          session("s-a3", { state: "stopped", runtimeState: "terminal", resumable: true }) ] },
        { target: "laptop", label: "laptop", reachable: true, sessions: [
          session("s-b1", { activity: "blocked", name: "<b>bold</b>" }) ],
          notifications: [{ id: "n1", sessionId: "s-b1", kind: "approval_required", createdAt: iso(120) }] },
        { target: "gone", label: "gone", reachable: false, error: "timeout", sessions: [], notifications: [] } ] }), 0)

      console.log("snapshot")
      check("rows built", svc.rows.length, 7)
      check("bar state", svc.counts.state, "needs")
      check("needs count", svc.counts.needs, 1)
      check("first section is Needs you", barPanel.sectionList[0].kind, "needs")
      check("needs row is the blocked one", barPanel.sectionList[0].rows[0].id, "s-b1")
      check("groups view lists Inbox and Deps", barPanel.sectionList.slice(1).map(function(s) { return s.name }).join(","), "Inbox,Deps")
      var inbox = null
      for (var bi = 0; bi < barPanel.sectionList.length; bi++) if (barPanel.sectionList[bi].name === "Inbox") inbox = barPanel.sectionList[bi]
      check("group-less session stays in Inbox", inbox ? inbox.nodes.map(function(n) { return n.row.id }).join(",") : "", "s-a1x,s-a2")
      check("group-less session is top-level", inbox ? inbox.nodes.map(function(n) { return n.depth }).join(",") : "", "0,0")
      check("group-less orphan folds at depth 0", inbox ? inbox.nodes.some(function(n) { return n.row.id === "s-a1x" && n.depth === 0 }) : false, true)
      check("ended hidden by default", barPanel.visibleRows.some(function(r) { return r.ownerState === "ended" }), false)
      check("worker folds under its manager", barPanel.visibleRows.filter(function(r) { return r.id === "s-a1w" }).length, 1)
      // A sub-session folds under its manager wherever the manager is
      // listed: s-a1w sits in Inbox but its manager s-a1 sits in Deps,
      // so the worker shows under Deps and Inbox holds the orphans.
      var deps = null
      for (var si = 0; si < barPanel.sectionList.length; si++) if (barPanel.sectionList[si].name === "Deps") deps = barPanel.sectionList[si]
      check("Deps section found", deps !== null, true)
      check("cross-group worker folds under its manager", deps.nodes.map(function(n) { return n.row.id }).join(","), "s-a1o,s-a1")
      check("Deps depths", deps.nodes.map(function(n) { return n.depth }).join(","), "0,0")
      var depsManager = null
      for (var di = 0; di < deps.nodes.length; di++) if (deps.nodes[di].row.id === "s-a1") depsManager = deps.nodes[di]
      check("Deps manager found", depsManager !== null, true)
      check("folded manager carries the fold", depsManager ? depsManager.collapsed : false, true)
      // M1: Deps lists s-a1o and the s-a1 manager, while `members`
      // counts only the section's own rows (the Inbox worker is the
      // manager's section-mate here), so right-click removal must
      // still refuse the group.
      check("Deps owns its shown rows", deps ? deps.members : -1, 2)
      check("Deps shows its shown rows", deps ? deps.count : -1, 2)
      check("flat list hides the worker", barPanel.items.filter(function(i) { return i.type === "row" }).map(function(i) { return i.row.id }).join(","), "s-b1,s-a1x,s-a2,s-a1o,s-a1")
      svc.toggleSub(depsManager.row)
      // Top-level roots sort newest-first (rowOrder): the orphan s-a1o
      // (iso(10)) stays ahead of the manager s-a1 (iso(30)) even when the
      // manager is open; parent-before-child still holds inside the fold.
      check("opened manager lists parent before child", barPanel.items.filter(function(i) { return i.type === "row" }).map(function(i) { return i.row.id }).join(","), "s-b1,s-a1x,s-a2,s-a1o,s-a1,s-a1w")
      var workerItem = null
      for (var wi = 0; wi < barPanel.items.length; wi++) if (barPanel.items[wi].type === "row" && barPanel.items[wi].row.id === "s-a1w") workerItem = barPanel.items[wi]
      check("child depth", workerItem ? workerItem.depth : -1, 1)
      var opened = null
      for (var oi = 0; oi < barPanel.sectionList.length; oi++) if (barPanel.sectionList[oi].name === "Deps") opened = barPanel.sectionList[oi]
      // nodes[0] is the newer orphan, not the manager: address it by id.
      var openedManager = null
      for (var om = 0; om < opened.nodes.length; om++) if (opened.nodes[om].row.id === "s-a1") openedManager = opened.nodes[om]
      check("Deps manager still listed", openedManager !== null, true)
      svc.toggleSub(openedManager.row)
      check("toggled back, worker hidden again", barPanel.items.filter(function(i) { return i.type === "row" }).map(function(i) { return i.row.id }).join(","), "s-b1,s-a1x,s-a2,s-a1o,s-a1")
      check("multi host", barPanel.multiHost, true)
      check("unreachable host listed", barPanel.unreachableHosts.length, 1)

      console.log("open panel")
      barPanel.open()
      check("content loaded", barPanel.panelContent !== null, true)

      console.log("filters")
      barPanel.toggleState("ended")
      check("ended chip shows ended only", barPanel.visibleRows.map(function(r) { return r.id }).join(","), "s-a3")
      barPanel.clearFilters()
      barPanel.setFilter("host", "laptop")
      check("host filter", barPanel.visibleRows.map(function(r) { return r.id }).join(","), "s-b1")
      barPanel.clearFilters()
      barPanel.setFilter("query", "GH PR")
      check("search matches work badge", barPanel.visibleRows.map(function(r) { return r.id }).join(","), "s-a1")
      barPanel.clearFilters()

      console.log("view")
      svc.setView("state")
      check("state view sections", barPanel.sectionList.map(function(s) { return s.id }).join(","), "needs-you,state:working,state:idle")
      // Same newest-first order as the Deps section: the orphan s-a1o
      // (iso(10)) sorts ahead of the folded manager s-a1 (iso(30)).
      check("state view folds too", barPanel.sectionList[1].nodes.map(function(n) { return n.row.id }).join(","), "s-a1x,s-a1o,s-a1")
      svc.setView("groups")

      console.log("sheets")
      var row = barPanel.sectionList[0].rows[0]
      barPanel.openSheet("actions", row)
      var sheet = barPanel.panelContent ? findSheet(barPanel.panelContent) : null
      check("action sheet built", sheet !== null && sheet.options.length > 5, true)
      check("first action opens the terminal", sheet ? sheet.options[0].label : "", barPanel.t("action.openTerminal"))
      barPanel.openSheet("group", row)
      check("group sheet offers Inbox, Deps, new", sheet ? sheet.options.map(function(o) { return o.label }).join(",") : "",
            [barPanel.t("group.inbox"), "Deps", barPanel.t("menu.newGroup")].join(","))
      barPanel.openSheet("state")
      check("state sheet has six states", sheet ? sheet.options.length : 0, 6)
      barPanel.openSheet("project")
      check("project sheet", sheet ? sheet.options.length : 0, 2)
      check("list stays put under a sheet", barPanel.panelContent.listFlick.interactive, false)
      check("short picker has no search field", sheet.searchable, false)
      for (var g = 0; g < 12; g++) svc.addGroup("group-" + g)
      barPanel.openSheet("group", row)
      check("long picker gets fuzzy search", sheet.searchable, true)
      barPanel.pickerQuery = "gp11"
      check("fuzzy ranks the match first", sheet.options.length > 0 ? sheet.options[0].label : "", "group-11")
      barPanel.closeSheet()
      for (var g2 = 0; g2 < 12; g2++) svc.removeGroup("group-" + g2)

      console.log("new session pickers")
      barPanel.newSessionFrom(null)
      svc.form = { host: "local", loading: false, error: "",
                   agents: ["claude", "codex", "shell"],
                   projects: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "pohunek-companion-android"]
                     .map(function(l, i) { return { id: "p-" + i, label: l } }) }
      var pickers = findAll(barPanel.panelContent.newForm, function(i) { try { return i.fuzzy !== undefined && i.matches !== undefined } catch (e) { return false } })
      check("three pickers", pickers.length, 3)
      var projectPicker = pickers.filter(function(p) { return p.emptyLabel !== "" })[0]
      check("11 projects → fuzzy select", projectPicker ? projectPicker.fuzzy : "", true)
      check("3 agents → chips", pickers.filter(function(p) { return p.emptyLabel === "" && p.options.length === 3 })[0].fuzzy, false)
      projectPicker.open()
      projectPicker.query = "pca"
      check("fuzzy project match", projectPicker.matches[0].label, "pohunek-companion-android")
      projectPicker.choose(projectPicker.matches[0].value)
      check("picked project", barPanel.panelContent.newForm.project, "pohunek-companion-android")
      barPanel.back()

      console.log("icon")
      check("bar icon is the prompt plate", findAll(barPanel, function(i) { try { return i.cursorColor !== undefined && i.plate !== undefined } catch (e) { return false } }).length, 1)

      console.log("machines")
      svc.machines = [{ label: "laptop", target: "me@laptop", enabled: true },
                      { label: "newbox", target: "me@newbox.lan", enabled: true }]
      check("herdr machine without pohunek", svc.machinesWithoutPohunek.map(function(m) { return m.label }).join(","), "newbox")
      check("ssh target validation", [svc.validSshTarget("me@box"), svc.validSshTarget("-oProxyCommand=x"), svc.validSshTarget("a b")].join(","), "true,false,false")
      svc.machines = []

      console.log("help")
      barPanel.page = "help"
      var helpPage = findAll(barPanel.panelContent, function(i) { try { return i.sections !== undefined && i.visible } catch (e) { return false } })[0]
      check("help page shows", helpPage !== undefined, true)
      check("help explains Ctrl+\\", helpPage ? helpPage.sections[0].keys[1].keys.join("+") : "", "Ctrl+\\")
      barPanel.back()

      console.log("pages")
      barPanel.showDetails(row)
      check("details page", barPanel.page, "details")
      barPanel.back()
      barPanel.page = "hosts"
      check("hosts page", barPanel.page, "hosts")
      barPanel.back()
      barPanel.newSessionFrom(row)
      check("new session page", barPanel.page, "new")
      barPanel.back()
      check("back to list", barPanel.page, "list")

      console.log("keyboard")
      barPanel.cursorActive = true
      barPanel.cursor = 0
      barPanel.moveCursor(1)
      check("cursor on the needs row", barPanel.currentRow() ? barPanel.currentRow().id : "", "s-b1")
      // Drive to the Inbox header by section id, not by a hardcoded index.
      var inboxHeader = -1
      for (var hi = 0; hi < barPanel.items.length; hi++)
        if (barPanel.items[hi].type === "header" && barPanel.items[hi].section.id === "group:inbox") inboxHeader = hi
      check("Inbox header found", inboxHeader >= 0, true)
      var inboxSec = null
      for (var ib = 0; ib < barPanel.sectionList.length; ib++) if (barPanel.sectionList[ib].name === "Inbox") inboxSec = barPanel.sectionList[ib]
      var collapsedBefore = inboxSec.collapsed
      barPanel.cursor = inboxHeader
      barPanel.activate()
      var inboxAfter = null
      for (var ia = 0; ia < barPanel.sectionList.length; ia++) if (barPanel.sectionList[ia].name === "Inbox") inboxAfter = barPanel.sectionList[ia]
      check("Enter on a group header collapses it", inboxAfter ? inboxAfter.collapsed : collapsedBefore, !collapsedBefore)
      svc.toggleCollapsed(inboxAfter.id)
      // The folded Deps manager: Enter opens it in place.
      var managerIdx = -1
      for (var mj = 0; mj < barPanel.items.length; mj++)
        if (barPanel.items[mj].type === "row" && barPanel.items[mj].row.id === "s-a1") managerIdx = mj
      check("Deps manager row found", managerIdx >= 0, true)
      barPanel.cursor = managerIdx
      var openedBefore = barPanel.items.length
      barPanel.activate()
      check("Enter opens a folded manager", barPanel.items.length, openedBefore + 1)
      check("Enter lands on the manager row", barPanel.currentRow() ? barPanel.currentRow().id : "", "s-a1")
      // The left key helper folds a sub-session back under its manager and
      // lands the cursor on the manager; on an open parent it folds itself.
      var workerIdx = -1
      for (var wj = 0; wj < barPanel.items.length; wj++)
        if (barPanel.items[wj].type === "row" && barPanel.items[wj].row.id === "s-a1w") workerIdx = wj
      barPanel.cursor = workerIdx
      var workerRow = barPanel.currentRow()
      check("cursor on the worker", workerRow ? workerRow.id : "", "s-a1w")
      var workerEntry = null
      for (var ei = 0; ei < barPanel.items.length; ei++)
        if (barPanel.items[ei].type === "row" && barPanel.items[ei].row.id === "s-a1w") workerEntry = barPanel.items[ei]
      check("worker can fold back", workerEntry !== null && (workerEntry.depth || 0) > 0, true)
      check("foldBack folds to the manager", barPanel.foldBack(workerEntry), true)
      check("foldBack lands on the manager", barPanel.currentRow() ? barPanel.currentRow().id : "", "s-a1")
      check("folded back, worker hidden again", barPanel.items.length, openedBefore)
      var managerEntry = null
      for (var mi = 0; mi < barPanel.items.length; mi++)
        if (barPanel.items[mi].type === "row" && barPanel.items[mi].row.id === "s-a1") managerEntry = barPanel.items[mi]
      check("foldBack on a folded manager does nothing", barPanel.foldBack(managerEntry), false)
      barPanel.activate()
      var managerEntryOpen = null
      for (var mo = 0; mo < barPanel.items.length; mo++)
        if (barPanel.items[mo].type === "row" && barPanel.items[mo].row.id === "s-a1") managerEntryOpen = barPanel.items[mo]
      check("foldBack closes the open manager", barPanel.foldBack(managerEntryOpen), true)
      check("foldBack leaves the cursor on the parent", barPanel.currentRow() ? barPanel.currentRow().id : "", "s-a1")
      check("parent folded again", barPanel.items.length, openedBefore)

      console.log("get started card")
      var card = findAll(barPanel.panelContent, function(i) { try { return i.isOnboardCard === true } catch (e) { return false } })[0]
      check("card exists", card !== undefined, true)
      svc.onboardingRecordPresent = false
      check("card ready without a record", svc.onboarding.state, "ready")
      check("ready card shows", card ? card.visible : false, true)
      svc.onboardAgents = ["codex", "claude"]
      check("picker preselects the first agent", card ? card.pickedAgent : "", "codex")
      svc.dismissOnboarding()
      check("Not now dismisses", svc.onboarding.state, "dismissed")
      check("dismissed card hides", card ? card.visible : true, false)
      svc.onboardAgain()
      check("Run onboarding again shows it", svc.onboarding.state, "ready")
      svc.onboardingAgain = false
      svc.onboardingRecordPresent = true
      svc.saveLayout(Object.assign({}, svc.layout, { onboardingDismissed: false }))
      check("record and no session: done", svc.onboarding.state, "done")
      check("done card hides", card ? card.visible : true, false)
      svc.applySnapshot(JSON.stringify({ installed: true, hosts: [
        { target: "local", label: "workstation", local: true, reachable: true, notifications: [], sessions: [
          session("s-on", { onboardMode: "guided" }) ] } ] }), 0)
      check("onboard session: running", svc.onboarding.state, "running")
      check("running card shows", card ? card.visible : false, true)
      check("Open targets the onboard session", svc.onboarding.target, "s-on")
      check("onboard tool arguments are validated",
            [svc.toolArgsValid("onboard", ["--launch-only", "--agent", "claude"]),
             svc.toolArgsValid("onboard", ["--agent", "x'; rm -rf ~"]),
             svc.toolArgsValid("onboard", ["--yes"])].join(","), "true,false,false")
      check("the answer tool arguments are validated",
            [svc.toolArgsValid("hofmistr-answer", ["hofmistr", "q-1a01", "7b7d"]),
             svc.toolArgsValid("hofmistr-answer", ["hofmistr", "q-1A01", "7b7d"]),
             svc.toolArgsValid("hofmistr-answer", ["hofmistr", "q-1a01", "zz"]),
             svc.toolArgsValid("hofmistr-answer", ["-x", "q-1a01", "7b7d"])].join(","), "true,false,false,false")
      var maxHex = new Array(65537).join("a")
      check("the answer tool keeps the argv ceiling",
            [svc.toolArgsValid("hofmistr-answer", ["hofmistr", "q-1a01", maxHex]),
             svc.toolArgsValid("hofmistr-answer", ["hofmistr", "q-1a01", maxHex + "a"])].join(","), "true,false")
      check("the long answer path is validated",
            [svc.toolArgsValid("hofmistr-answer", ["--prepare", "hofmistr", "q-1a01"]),
             svc.toolArgsValid("hofmistr-answer", ["--prepare", "-x", "q-1a01"]),
             svc.toolArgsValid("hofmistr-answer", ["--prepare", "hofmistr", "q-1A01"]),
             svc.toolArgsValid("hofmistr-answer", ["--prepare", "hofmistr", "q-1a01", "extra"])].join(","),
            "true,false,false,false")
      check("an answer without a fresh read is refused",
            [svc.answerBoard(null, {}), svc.answerBoard({ id: "q-1a01", stale: true, fields: [] }, {})].join(","),
            "false,false")
      svc.applySnapshot("", 127)
      svc.onboardingRecordPresent = true
      svc.onboardAutoVersion = "0.43.0"
      svc.applySnapshot(JSON.stringify({ installed: true, hosts: [
        { target: "local", label: "workstation", local: true, reachable: true, notifications: [], sessions: [
          session("s-lost", { onboardMode: "guided", runtimeState: "lost", resumable: true, activity: "idle" }) ] } ] }), 0)
      check("lost onboard session: interrupted", svc.onboarding.state, "interrupted")
      check("interrupted card shows", card ? card.visible : false, true)
      check("interrupted card resumes the lost session", svc.onboarding.target + "/" + svc.onboarding.resumable, "s-lost/true")
      svc.onboardingRecordPresent = false
      check("interrupted needs the record", svc.onboarding.state, "ready")
      card.mode = "automatic"
      check("automatic text names the requirement", card.modeText.indexOf("needs pohunek 0.43.0 or newer") >= 0, true)
      check("automatic text has no stale version", card.modeText.indexOf("(pohunek 0.43.0") < 0, true)
      svc.onboardAutoVersion = ""
      check("no versions file: the text names no version", card.modeText.indexOf("0.4") < 0, true)
      card.mode = "guided"
      svc.onboardingRecordPresent = true
      svc.applySnapshot("", 127)
      check("no pohunek: missing", svc.onboarding.state, "missing")
      check("missing card shows", card ? card.visible : false, true)

      console.log("blocked dialog on new session")
      var offer = findAll(barPanel.panelContent, function(i) { try { return i.isBlockedOffer === true } catch (e) { return false } })[0]
      check("offer exists", offer !== undefined, true)
      check("no offer without a failure", offer ? offer.visible : true, false)
      svc.blockedStart = { spec: { host: "local", agent: "claude", prompt: "fix the bug" } }
      check("blocked failure shows the offer", offer ? offer.visible : false, true)
      var keptPrompt = findAll(offer, function(i) { try { return i.objectName === "blockedPrompt" } catch (e) { return false } })[0]
      check("offer shows the retained prompt", keptPrompt ? keptPrompt.text : "", "fix the bug")
      svc.dismissBlockedStart()
      check("Dismiss hides the offer", offer ? offer.visible : true, false)
      svc.heldPrompt = { target: "s-held", text: "fix the bug" }
      check("held prompt belongs to its session", svc.hasHeldPrompt({ target: "s-held" }) + "/" + svc.hasHeldPrompt({ target: "s-other" }), "true/false")
      svc.heldPrompt = null

      console.log("group removal")
      // A Deps worker folds under its manager in Inbox, so Deps shows
      // 0 rows but still owns its worker: the header is kept and a
      // right-click must refuse removal (Panel.qml gates on members).
      svc.applySnapshot(JSON.stringify({ installed: true, hosts: [
        { target: "local", label: "workstation", local: true, reachable: true, notifications: [], sessions: [
          session("s-g1", { group: "Inbox", activity: "working" }),
          session("s-g2", { group: "Deps", activity: "working", spawned_by: { session_id: "s-g1", daemon_id: "d-1" } }) ] } ] }), 0)
      svc.saveLayout(Object.assign({}, svc.layout, { groups: ["Deps"] }))
      var keptDeps = null
      for (var kd = 0; kd < barPanel.sectionList.length; kd++) if (barPanel.sectionList[kd].id === "group:deps") keptDeps = barPanel.sectionList[kd]
      check("emptied Deps is kept", keptDeps !== null, true)
      check("kept Deps shows 0", keptDeps ? keptDeps.count : -1, 0)
      check("kept Deps still owns its worker", keptDeps ? keptDeps.members : -1, 1)
      var depsHeader = findAll(barPanel.panelContent, function(i) { try { return i.sec !== undefined && i.sec && i.sec.id === "group:deps" } catch (e) { return false } })[0]
      check("Deps header declares its section", depsHeader !== undefined, true)
      check("Deps header delegates the kept section", depsHeader ? depsHeader.sec.members : -1, 1)
      depsHeader.rightClicked()
      check("right-click refuses a group with members", (svc.layout.groups || []).indexOf("Deps") >= 0, true)
      var keptStill = null
      for (var ks = 0; ks < barPanel.sectionList.length; ks++) if (barPanel.sectionList[ks].id === "group:deps") keptStill = barPanel.sectionList[ks]
      check("refused click keeps the Deps header", keptStill !== null, true)
      svc.removeGroup("Deps")
      var keptAfter = null
      for (var ka = 0; ka < barPanel.sectionList.length; ka++) if (barPanel.sectionList[ka].id === "group:deps") keptAfter = barPanel.sectionList[ka]
      check("direct removal still drops an owned group", keptAfter === null, true)

      console.log("managers")
      // The board is synthetic: one answerable question (choice, confirm,
      // short text) and one request the panel only opens on the board.
      var boardSnapshot = JSON.stringify({ installed: true, board: {
        state: "ok", url: "http://127.0.0.1:8791", more: 0, items: [
          { type: "question", id: "q-1a01", order: 1, title: "Synthetic question?", detail: "demo",
            body: "Plain <b>text</b> stays text", bodyClipped: true, grantScope: "", fields: [
              { name: "lane", label: "Lane", required: true, type: "choice", multiple: false,
                options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], recommended: "b", why: "" },
              { name: "ok", label: "OK", required: true, type: "boolean" },
              { name: "name", label: "Name", required: false, type: "text", multiline: false, maxLength: 20 } ] },
          // What fetch.py emits when it had to drop a choice option: the field
          // is unreadable, so the row is answered on the board, never in place.
          { type: "question", id: "q-1a02", order: 2, title: "Which lane, then?",
            detail: "demo", body: "", bodyClipped: false, grantScope: "", fieldsComplete: true,
            fields: [{ name: "lane", label: "Lane", required: true, type: "unsupported" }] },
          { type: "request", id: "rq-2b01", order: 3, title: "Synthetic request" } ] },
        hosts: [ { target: "local", label: "workstation", local: true, reachable: true, notifications: [],
                   sessions: [ session("s-m1", { activity: "working" }) ] } ] })
      svc.applySnapshot(boardSnapshot, 0)
      var fit = barPanel.boardSection ? barPanel.boardSection.nodes[0].row : null
      var dropped = barPanel.boardSection ? barPanel.boardSection.nodes[1].row : null
      var ask = barPanel.boardSection ? barPanel.boardSection.nodes[2].row : null
      check("managers section exists", barPanel.boardSection !== null, true)
      check("managers lists every row", barPanel.boardSection ? barPanel.boardSection.count : -1, 3)
      check("a row keeps its manager", fit ? fit.manager : "", "demo")
      check("question is answerable in place", fit ? fit.answerable : false, true)
      check("a field with a dropped option stays on the board", dropped ? dropped.answerable : true, false)
      check("request is opened on the board", ask ? ask.answerable : true, false)
      check("managers leads while no session waits", barPanel.blocks.length > 0 ? barPanel.blocks[0].kind : "", "board")
      check("managers header and rows are in the flat list", barPanel.items.filter(function(i) { return i.section && i.section.kind === "board" }).length, 4)
      barPanel.openAnswer(fit)
      check("answer page opens", barPanel.page, "answer")
      check("answer page holds the question", barPanel.answerItem ? barPanel.answerItem.id : "", "q-1a01")
      check("a clipped body is flagged before answering", barPanel.answerItem ? barPanel.answerItem.bodyClipped : false, true)
      barPanel.back()
      check("answer page backs out to the list", barPanel.page, "list")
      check("no answer item after backing out", barPanel.answerItem, null)

      console.log("managers handlers")
      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)

      // What the owner actually clicks: chips inside a row, the page's own
      // controls, the sheet options and the keys. Every one of these handlers
      // must run, so each check drives the same signal the UI fires.
      function isChip(item) {
        try { return item.tint !== undefined && item.bordered === undefined && item.text !== undefined && item.visible === true }
        catch (e) { return false }
      }
      function isEntry(item) { try { return item.entry !== undefined && item.itemIndex !== undefined } catch (e) { return false } }
      function isBoardRow(item) {
        try { return isEntry(item) && item.entry.row !== undefined && item.entry.section && item.entry.section.kind === "board" }
        catch (e) { return false }
      }
      function isPage(item) { try { return item.setInput !== undefined && item.inputs !== undefined } catch (e) { return false } }
      function rowDelegate(id) {
        var all = findAll(barPanel.panelContent, isBoardRow)
        for (var i = 0; i < all.length; i++) if (all[i].entry.row.id === id) return all[i]
        return null
      }
      function chipsIn(item, text) {
        return item ? findAll(item, function(i) { return isChip(i) && i.text === text }) : []
      }
      function buttonIn(item, text) {
        return item ? findAll(item, function(i) { try { return i.bordered !== undefined && i.text === text } catch (e) { return false } })[0] : undefined
      }

      var fitRow = rowDelegate("q-1a01")
      var droppedRow = rowDelegate("q-1a02")
      var askRow = rowDelegate("rq-2b01")
      check("every board row is a delegate", [fitRow, droppedRow, askRow].filter(function(d) { return d !== null }).length, 3)
      check("the delegate shows the manager it was given",
            findAll(fitRow, function(i) { try { return typeof i.text === "string" && i.text.indexOf("demo") >= 0 } catch (e) { return false } }).length, 1)
      check("only the answerable row offers Answer in place", chipsIn(fitRow, barPanel.t("board.answer")).length, 1)
      check("a row the panel cannot fill offers no Answer", chipsIn(droppedRow, barPanel.t("board.answer")).length, 0)
      var rowAnswer = chipsIn(fitRow, barPanel.t("board.answer"))[0]
      if (rowAnswer) rowAnswer.clicked()
      check("the row's Answer chip opens the page", barPanel.page, "answer")
      var form = findAll(barPanel.panelContent, isPage)[0]
      check("the answer page holds the row it was opened for", form && form.item ? form.item.id : "", "q-1a01")
      check("the board's recommendation starts selected", form ? form.inputs.lane : -1, 1)
      var send = buttonIn(form, barPanel.t("board.answer"))
      check("Answer stays off until the form fits", send ? send.enabled : true, false)
      check("every option is a chip on the page", chipsIn(form, "B").length, 1)
      var laneA = chipsIn(form, "A")[0]
      if (laneA) laneA.clicked()
      check("clicking an option keeps the chosen one", form ? form.inputs.lane : -1, 0)
      check("and the chip shows as selected", chipsIn(form, "A").length === 1 && chipsIn(form, "A")[0].selected === true, true)
      var yes = chipsIn(form, barPanel.t("board.yes"))[0]
      if (yes) yes.clicked()
      check("the Yes chip sets the boolean", form ? form.inputs.ok : null, true)
      var nameField = findAll(form, function(i) {
        try { return i.visible === true && i.maximumLength !== undefined && i.textEdited !== undefined } catch (e) { return false }
      })[0]
      check("the text field is on the page", nameField !== undefined, true)
      if (nameField) { nameField.text = "demo-sample"; nameField.textEdited() }
      check("editing the text field carries the text", form ? form.inputs.name : "", "demo-sample")
      check("the form is now complete", form ? form.check.ok : false, true)
      check("Answer is offered once the form fits", send ? send.enabled : false, true)
      if (send) send.clicked()
      check("Answer sends and returns to the list", barPanel.page, "list")
      check("and the page is cleared", barPanel.answerItem, null)

      // Every door to the board itself: the b key, the section header, a row it
      // cannot answer, and the row's sheet.
      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      check("the panel content carries the keys", barPanel.panelContent !== null && barPanel.panelContent.textKey !== undefined, true)
      barPanel.panelContent.textKey("b", 0)
      check("b leaves the list as it was", barPanel.page, "list")
      var headerRow = findAll(barPanel.panelContent, function(i) {
        try { return isEntry(i) && i.entry.row === undefined && i.entry.section && i.entry.section.kind === "board" }
        catch (e) { return false }
      })[0]
      var headerOpen = chipsIn(headerRow, barPanel.t("board.open") + " ↗")[0]
      check("the section header offers the board", headerOpen !== undefined, true)
      if (headerOpen) headerOpen.clicked()

      droppedRow = rowDelegate("q-1a02")
      if (droppedRow) droppedRow.rightClicked()
      check("right-click opens the board sheet", barPanel.sheet, "boardActions")
      var boardSheet = findSheet(barPanel.panelContent)
      check("a form the panel cannot fill is offered the board only", boardSheet ? boardSheet.options.length : -1, 1)
      check("and the option is the board itself", boardSheet && boardSheet.options.length === 1 ? boardSheet.options[0].label : "", barPanel.t("board.openThis"))
      if (boardSheet && boardSheet.options.length === 1) boardSheet.options[0].run()

      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      fitRow = rowDelegate("q-1a01")
      if (fitRow) fitRow.rightClicked()
      boardSheet = findSheet(barPanel.panelContent)
      check("an answerable row's sheet offers Answer and the board", boardSheet ? boardSheet.options.length : -1, 2)
      if (boardSheet && boardSheet.options.length === 2) boardSheet.options[0].run()
      check("the sheet's Answer opens the page", barPanel.page, "answer")
      barPanel.back()
      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      fitRow = rowDelegate("q-1a01")
      if (fitRow) fitRow.rightClicked()
      boardSheet = findSheet(barPanel.panelContent)
      check("the sheet keeps the row it was opened for", boardSheet && boardSheet.options.length === 2, true)
      if (boardSheet && boardSheet.options.length === 2) boardSheet.options[1].run()

      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      askRow = rowDelegate("rq-2b01")
      if (askRow) askRow.clicked()
      check("clicking a request stays on the list", barPanel.page, "list")
      droppedRow = rowDelegate("q-1a02")
      if (droppedRow) droppedRow.clicked()
      check("clicking a form it cannot fill stays on the list", barPanel.page, "list")
      barPanel.openAnswer(barPanel.boardSection.nodes[1].row)
      var blocked = findAll(barPanel.panelContent, isPage)[0]
      check("the blocked page says where the form is answered",
            blocked ? findAll(blocked, function(i) { return i.visible === true && i.text === barPanel.t("board.answerOnBoard") }).length : 0, 1)
      check("and it cannot send", blocked ? blocked.check.ok : true, false)
      barPanel.back()

      // The remaining doors: Enter on a row, the row's action button, and the
      // page's own board button. Each goes through a different handler.
      function cursorOn(id) {
        barPanel.cursorActive = true
        barPanel.cursor = barPanel.items.map(function(i) { return i.row ? i.row.id : "" }).indexOf(id)
        var landed = barPanel.current()
        return landed && landed.row ? landed.row.id : ""
      }
      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      check("the cursor sits on the answerable row", cursorOn("q-1a01"), "q-1a01")
      barPanel.panelContent.activateRequested(0)
      check("Enter opens the answer page", barPanel.page, "answer")
      var openOnBoard = buttonIn(findAll(barPanel.panelContent, isPage)[0], barPanel.t("board.openThis"))
      check("the page offers the board itself", openOnBoard !== undefined, true)
      if (openOnBoard) openOnBoard.clicked()
      check("the page's board button closes the panel", barPanel.opened, false)

      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      check("the cursor sits on the request", cursorOn("rq-2b01"), "rq-2b01")
      barPanel.panelContent.activateRequested(0)
      check("Enter on a request stays on the list", barPanel.page, "list")

      barPanel.open()
      svc.applySnapshot(boardSnapshot, 0)
      fitRow = rowDelegate("q-1a01")
      var rowAction = findAll(fitRow, function(i) {
        try { return typeof i.iconText === "string" && i.iconText.length > 0 } catch (e) { return false }
      })[0]
      check("the row carries an action button", rowAction !== undefined, true)
      if (rowAction) rowAction.clicked()
      check("the row's action button opens the sheet", barPanel.sheet, "boardActions")
      barPanel.closeSheet()

      svc.applySnapshot(JSON.stringify({ installed: true, board: { state: "missing" }, hosts: [
        { target: "local", label: "workstation", local: true, reachable: true, notifications: [],
          sessions: [ session("s-m1", { activity: "working" }) ] } ] }), 0)
      check("missing hofmistr hides managers", barPanel.boardSection, null)
      svc.applySnapshot(boardSnapshot, 0)
      svc.applySnapshot(JSON.stringify({ installed: true, board: { state: "unreachable" }, hosts: [
        { target: "local", label: "workstation", local: true, reachable: true, notifications: [],
          sessions: [ session("s-m1", { activity: "working" }) ] } ] }), 0)
      check("an unreachable board keeps its last rows", barPanel.boardSection ? barPanel.boardSection.count : -1, 3)
      check("the kept rows keep their manager", barPanel.boardSection ? barPanel.boardSection.nodes[0].row.manager : "", "demo")
      check("the kept rows say they are stale", barPanel.boardSection ? barPanel.boardSection.stale : false, true)

      // The session poll runs with --no-board, so its snapshot must leave the
      // board alone; the board's own read lands separately and updates it.
      function workingSnapshot(board) {
        var snap = { installed: true, hosts: [
          { target: "local", label: "workstation", local: true, reachable: true, notifications: [],
            sessions: [ session("s-m1", { activity: "working" }) ] } ] }
        if (board !== undefined) snap.board = board
        return JSON.stringify(snap)
      }
      svc.applySnapshot(workingSnapshot(), 0)
      check("a session-only snapshot leaves the board", barPanel.boardSection ? barPanel.boardSection.count : -1, 3)
      svc.applyBoard({ state: "ok", url: "http://127.0.0.1:8791", more: 0, dropped: 1, items: [
        { type: "run", id: "x-3c01", order: 0, title: "Nightly", detail: "", body: "", bodyClipped: false,
          grantScope: "", fields: [], fieldsComplete: true } ] }, Date.now())
      check("a board read that lands later updates the section",
            barPanel.boardSection ? barPanel.boardSection.count : -1, 1)
      check("and counts the rows it dropped", barPanel.boardSection ? barPanel.boardSection.dropped : -1, 1)

      svc.applySnapshot(workingSnapshot({ state: "missing" }), 0)
      check("missing hofmistr still hides managers", barPanel.boardSection, null)
      svc.applySnapshot(workingSnapshot({ state: "error", error: "invalid_envelope", message: "" }), 0)
      check("an error with no rows keeps the header", barPanel.boardSection !== null, true)
      check("and says the CLI's reason", barPanel.boardSection ? barPanel.boardSection.error : "", "invalid_envelope")
      check("with no rows", barPanel.boardSection ? barPanel.boardSection.count : -1, 0)
      svc.applySnapshot(workingSnapshot({ state: "missing" }), 0)
      svc.applySnapshot(workingSnapshot({ state: "unreachable", error: "timeout", message: "" }), 0)
      check("an unreachable board with no rows keeps the header", barPanel.boardSection !== null, true)
      check("and says it timed out", barPanel.boardSection ? barPanel.boardSection.error : "", "timeout")
      svc.applySnapshot(workingSnapshot({ state: "ok", url: "http://127.0.0.1:8791", more: 0, dropped: 4, items: [] }), 0)
      check("a read that dropped every row keeps the header", barPanel.boardSection !== null, true)
      check("and shows the dropped count", barPanel.boardSection ? barPanel.boardSection.dropped : -1, 4)

      // Production applies a board read from boardProc, not from the session
      // snapshot. Drive its finished signal so the exit/JSON handling and the
      // header labels are checked on the path the panel actually uses.
      console.log("board process handler")
      function boardProcess() {
        var list = svc.data || []
        for (var i = 0; i < list.length; i++) if (list[i].objectName === "boardProc") return list[i]
        return null
      }
      function boardHeaderRow() {
        return findAll(barPanel.panelContent, function(i) {
          try { return isEntry(i) && i.entry.row === undefined && i.entry.section && i.entry.section.kind === "board" }
          catch (e) { return false }
        })[0]
      }
      function headerHasText(text) {
        var header = boardHeaderRow()
        return header ? findAll(header, function(i) {
          try { return i.visible === true && i.text === text } catch (e) { return false }
        }).length : 0
      }
      var boardProcessItem = boardProcess()
      check("the board process is reachable", boardProcessItem !== null, true)
      svc.applyBoard({ state: "missing" }, Date.now())
      check("the board is hidden before the crash", barPanel.boardSection, null)
      if (boardProcessItem) boardProcessItem.finished("", 1)
      check("a crashed board read is an error", svc.board.state, "error")
      check("with the exit code", svc.board.error, "exit_1")
      check("and a reason", svc.board.message.indexOf("1") >= 0, true)
      check("the first failed read keeps the header", barPanel.boardSection !== null, true)
      check("with no rows", barPanel.boardSection ? barPanel.boardSection.count : -1, 0)
      barPanel.open()
      check("the header is in the panel", boardHeaderRow() !== undefined, true)
      check("the header shows the failed read's reason", headerHasText(svc.board.message), 1)

      svc.applyBoard(JSON.parse(boardSnapshot).board, Date.now())
      check("a good board is listed again", barPanel.boardSection ? barPanel.boardSection.count : -1, 3)
      if (boardProcessItem) boardProcessItem.finished("not json", 0)
      check("unparsable board output is an error", svc.board.state, "error")
      check("with the parse reason", svc.board.error, "invalid_json")
      check("and keeps the last rows", barPanel.boardSection ? barPanel.boardSection.count : -1, 3)
      check("but marks them stale", barPanel.boardSection ? barPanel.boardSection.stale : false, true)
      var staleFit = rowDelegate("q-1a01")
      check("answering is off after a broken read", chipsIn(staleFit, barPanel.t("board.answer")).length, 0)
      check("answerBoard refuses too", svc.answerBoard(staleFit ? staleFit.entry.row : fit, { lane: 1, ok: true, name: "x" }), false)
      if (boardProcessItem) boardProcessItem.finished("{}", 0)
      check("a read without a board block is an error", svc.board.error, "invalid_envelope")
      check("and its reason is shown", headerHasText(svc.board.message), 1)

      console.log(failures === 0 ? "ALL OK" : failures + " FAILED")
      Qt.quit()
    }

    function findAll(item, pred) {
      var out = []
      if (!item) return out
      if (pred(item)) out.push(item)
      var kids = []
      try { var list = item.children || []; for (var k = 0; k < list.length; k++) kids.push(list[k]) } catch (e) { return out }
      for (var i = 0; i < kids.length; i++) out = out.concat(findAll(kids[i], pred))
      var content = null
      try { content = item.contentItem } catch (e2) { }
      if (content && content !== item && kids.indexOf(content) < 0) out = out.concat(findAll(content, pred))
      return out
    }

    function findSheet(item) {
      if (!item) return null
      if (item.options !== undefined && item.buildOptions !== undefined) return item
      for (var i = 0; i < item.children.length; i++) {
        var found = findSheet(item.children[i])
        if (found) return found
      }
      return null
    }
  }
}
