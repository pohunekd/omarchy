.pragma library

// Pure decisions for the pohunek bar widget, following the pohunek
// companions (desktop and Android): the owner state of a session, the
// "Needs you" section, groups shared through the `companion.group` metadata
// key, Work-link badges, filters, and the bar badge. No I/O here; the
// Service feeds snapshots from fetch.py in and the Panel renders what comes
// out. Everything from the daemon is untrusted and is rendered as plain text.

var GROUP_KEY = "companion.group"
var INBOX = "Inbox"
var NEEDS_YOU = "needs-you"
var GROUP_NAME_MAX = 64
var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
var HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/

// Owner states, as the companions name them.
var STATES = ["needs", "working", "idle", "problem", "nostate", "ended"]
var STATE_ORDER = { needs: 0, problem: 1, working: 2, nostate: 3, idle: 4, ended: 5 }

function clip(value, limit) {
  if (value === undefined || value === null) return ""
  var text = String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]+/g, " ")
    .replace(/\s+/g, " ").trim()
  var max = limit || 200
  return text.length > max ? text.slice(0, max - 1) + "…" : text
}

function validSessionId(id) { return typeof id === "string" && ID_RE.test(id) }
function validHost(host) { return typeof host === "string" && HOST_RE.test(host) }

function validTarget(target) {
  var t = String(target || "")
  var slash = t.indexOf("/")
  if (slash < 0) return validSessionId(t)
  return validHost(t.slice(0, slash)) && validSessionId(t.slice(slash + 1))
}

function targetOf(host, id) { return !host || host === "local" ? id : host + "/" + id }
function keyOf(host, id) { return (host || "local") + "/" + id }

function parseTime(value) {
  if (typeof value === "number" && isFinite(value)) return value
  var ms = Date.parse(String(value || ""))
  return isFinite(ms) ? ms : 0
}

function baseName(path) {
  var text = clip(path, 400).replace(/\/+$/, "")
  var slash = text.lastIndexOf("/")
  return slash >= 0 ? text.slice(slash + 1) : text
}

// --- Owner state (pohunek-companion core/owner_state.rs) -------------------

function isEnded(s) {
  return s.state === "stopped" || s.state === "done" || s.state === "failed" || s.runtimeState === "lost"
}

function hasRuntimeProblem(s) {
  return s.runtimeState === "conflict" || s.runtimeState === "incompatible"
}

function hasRunningWork(s) {
  return (s.subagentsRunning || 0) > 0 || (s.backgroundRunning || 0) > 0
}

function isIdleWithoutWork(s) {
  return s.activity === "idle" && !hasRunningWork(s) && !isEnded(s) && !hasRuntimeProblem(s)
}

// An idle session counts as Idle only once it has been idle, with no
// subagent or background work, for the threshold; before that it reads as
// Working, like the companions.
function ownerState(s, openAttention, idleSince, now, thresholdMs) {
  if (isEnded(s)) return "ended"
  if (hasRuntimeProblem(s)) return "problem"
  if (openAttention || s.activity === "blocked") return "needs"
  if (s.activity === "working") return "working"
  if (s.activity === "idle") {
    var long = !hasRunningWork(s) && idleSince > 0 && now - idleSince >= thresholdMs
    return long ? "idle" : "working"
  }
  return "nostate"
}

// Carries the idle-since and needs-since clocks from one snapshot to the
// next. A session seen for the first time in a state starts its clock at its
// last update (not at the poll), so a widget restart does not reset hours of
// idling to "Working".
function trackClocks(previous, sessions, now) {
  var prev = previous || { idle: {}, needs: {} }
  var next = { idle: {}, needs: {} }
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i]
    var key = keyOf(s.host, s.id)
    var since = Math.min(now, parseTime(s.updatedAt) || now)
    if (isIdleWithoutWork(s)) next.idle[key] = prev.idle[key] || since
    if (s.activity === "blocked" && !isEnded(s)) next.needs[key] = prev.needs[key] || since
  }
  return next
}

// --- Work link badge (pohunek-companion core/badge.rs) ---------------------

function abbreviateProvider(p) {
  switch (String(p).toLowerCase()) {
  case "github": return "GH"
  case "gitlab": return "GL"
  case "linear": return "Linear"
  case "jira": return "Jira"
  default: return p
  }
}

function abbreviateKind(k) {
  switch (String(k).toLowerCase()) {
  case "issue": return ""
  case "pr": case "pull_request": case "pull-request": case "pullrequest": return "PR"
  case "mr": case "merge_request": case "merge-request": case "mergerequest": return "MR"
  default: return k
  }
}

function workBadge(work) {
  if (!work || !work.id) return ""
  var id = /^[0-9]+$/.test(work.id) ? "#" + work.id : work.id
  return [work.provider ? abbreviateProvider(work.provider) : "", work.kind ? abbreviateKind(work.kind) : "", id]
    .filter(function(p) { return p !== "" }).join(" ")
}

function safeUrl(url) {
  var u = String(url || "")
  return u.length <= 2048 && /^https?:\/\/[^\s]+$/.test(u) ? u : ""
}

// --- Groups ----------------------------------------------------------------

function checkGroupName(raw) {
  var name = String(raw || "").trim()
  if (name === "") return { ok: false, problem: "empty" }
  if (/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/.test(name))
    return { ok: false, problem: "control" }
  if (name.length > GROUP_NAME_MAX) return { ok: false, problem: "too_long" }
  return { ok: true, name: name }
}

function groupOf(s) {
  if (s.group === null || s.group === undefined) return INBOX
  var checked = checkGroupName(s.group)
  return checked.ok ? clip(checked.name, GROUP_NAME_MAX) : INBOX
}

function sameGroup(a, b) { return String(a).toLowerCase() === String(b).toLowerCase() }

// The manager a row folds under: `spawned_by` names the spawning session id,
// either as the daemon's {session_id, daemon_id} object or as a bare id. The
// daemon id is not compared: a session id is unique on its own, and a
// cross-host origin is a reference, not a session this panel resolves.
function parentIdOf(s) {
  var sb = s.spawnedBy === undefined ? s.spawned_by : s.spawnedBy
  var id = typeof sb === "string" ? sb : (sb && typeof sb === "object" ? sb.session_id : null)
  return validSessionId(id) ? id : ""
}

function subCollapseId(row) { return "sub:" + row.key }
// A group fold and a sub-session fold share the stored map, but under
// different prefixes: group or state section ids never start with `sub:`.
// Folded parents hide their count of sub-sessions under one row; the
// stored layout state is the ground truth (a folded id lists `true`,
// a missing id lists the default, open here), so an explicit `false`
// is the way an opener stays open.
function pruneFoldState(saved, liveKeys, keepStale) {
  var out = {}
  for (var id in saved) {
    if (Object.prototype.hasOwnProperty.call(saved, id)) {
      if (id.indexOf("sub:") !== 0) { out[id] = saved[id]; continue }
      if (liveKeys[id] || keepStale) out[id] = saved[id]
    }
  }
  return out
}
function liveSubKeys(treeTop) {
  var live = {}
  function walk(row) {
    live[subCollapseId(row)] = true
    for (var i = 0; i < row.children.length; i++) walk(row.children[i])
  }
  for (var t = 0; t < treeTop.length; t++) walk(treeTop[t])
  return live
}
function subOpenMap(collapsed, row, open, liveKeys) {
  var c = Object.assign({}, collapsed || {})
  var id = subCollapseId(row)
  if (open) { if (c[id] !== false) c[id] = false }
  else if (c[id] !== true) c[id] = true
  // Fold state only grows while managers spawn workers daily: forget the
  // `sub:` entries of rows that are gone from the snapshot, so the layout
  // file stays bounded.
  if (liveKeys) return pruneFoldState(c, liveKeys, false)
  return c
}
// --- Snapshot → rows -------------------------------------------------------

// snapshot: { hosts: [{target,label,reachable,sessions,notifications,...}] }
// stale: { hostTarget: [sessions…] } rows kept from the last good answer of a
// host that is unreachable now.
function buildRows(hosts, clocks, now, thresholdMs) {
  var attention = {}
  var waitingSince = {}
  var all = []
  var labels = {}
  for (var h = 0; h < hosts.length; h++) {
    var host = hosts[h]
    labels[host.target] = host.label || host.target
    var notes = host.notifications || []
    for (var n = 0; n < notes.length; n++) {
      if (!notes[n].sessionId) continue
      var nk = keyOf(host.target, notes[n].sessionId)
      attention[nk] = true
      var t = parseTime(notes[n].createdAt)
      if (t && (!waitingSince[nk] || t < waitingSince[nk])) waitingSince[nk] = t
    }
  }
  for (var i = 0; i < hosts.length; i++) {
    var hh = hosts[i]
    var sessions = hh.sessions || []
    for (var j = 0; j < sessions.length; j++) {
      var s = sessions[j]
      if (!validSessionId(s.id)) continue
      var key = keyOf(hh.target, s.id)
      var state = ownerState(s, !!attention[key], clocks.idle[key] || 0, now, thresholdMs)
      var project = clip(s.project, 80)
      all.push({
        key: key,
        id: s.id,
        host: hh.target,
        hostLabel: labels[hh.target],
        target: targetOf(hh.target, s.id),
        title: clip(s.name, 120) || project || baseName(s.cwd) || s.id,
        name: clip(s.name, 120),
        agent: clip(s.agent, 60),
        profile: clip(s.profile, 80),
        ownerState: state,
        state: clip(s.state, 20),
        activity: clip(s.activity, 20),
        runtimeState: clip(s.runtimeState, 20),
        project: project,
        branch: clip(s.branch, 120),
        cwd: clip(s.cwd, 400),
        worktree: clip(s.worktree, 400),
        parentId: parentIdOf(s),
        badge: workBadge(s.work),
        workUrl: safeUrl(s.work && s.work.url),
        role: clip(s.work && s.work.role, 60),
        group: groupOf(s),
        subagentsRunning: s.subagentsRunning || 0,
        backgroundRunning: s.backgroundRunning || 0,
        resumable: !!s.resumable && state === "ended",
        external: !!s.external,
        lossCause: clip(s.lossCause, 200),
        createdAt: parseTime(s.createdAt),
        updatedAt: parseTime(s.updatedAt),
        waitingSince: state === "needs" ? (waitingSince[key] || clocks.needs[key] || 0) : 0,
        stale: !hh.reachable,
        onboardMode: clip(s.onboardMode, 20),
        onboardState: clip(s.onboardState, 20)
      })
    }
  }
  return all
}

// --- Filters (search, State, Project, Host chips) ---------------------------

function matchesQuery(row, query) {
  var q = String(query || "").trim().toLowerCase()
  if (q === "") return true
  var hay = [row.title, row.name, row.project, row.branch, row.id, row.agent, row.profile, row.hostLabel, row.badge, row.group]
    .join("\n").toLowerCase()
  var words = q.split(/\s+/)
  for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) < 0) return false
  return true
}

// Ended sessions stay hidden until the Ended state is picked.
function applyFilters(rows, filters) {
  var f = filters || {}
  var states = f.states || []
  var out = []
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (states.length > 0 ? states.indexOf(r.ownerState) < 0 : r.ownerState === "ended") continue
    if (f.project && r.project !== f.project) continue
    if (f.host && r.host !== f.host) continue
    if (!matchesQuery(r, f.query)) continue
    out.push(r)
  }
  return out
}

function filterCount(filters) {
  var f = filters || {}
  return (f.states && f.states.length ? 1 : 0) + (f.project ? 1 : 0) + (f.host ? 1 : 0) + (f.query ? 1 : 0)
}

// --- Managers (board) ------------------------------------------------------

// The board's Needs you collection comes through the hofmistr CLI. Text is
// inert here: ids must match their kind's shape, field names are identifiers,
// and only loopback board URLs may reach xdg-open.
var BOARD_URL_RE = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})\/?$/i
var BOARD_KINDS = { question: "q", request: "rq", run: "x", backlog: "b" }
var BOARD_FIELD_RE = /^[A-Za-z0-9._-]{1,64}$/
function boardUnsafeField(name) { return name === "__proto__" || name === "constructor" || name === "prototype" }
var BOARD_MAX_ITEMS = 200
var BOARD_MAX_FIELDS = 16
var BOARD_MAX_OPTIONS = 64
// The board takes an option value up to its label limit (500 by default) and a
// plain-string option carries the whole sentence, so a value at that length is
// a real option, not a reason to drop it.
var BOARD_OPTION_VALUE_MAX = 500
var BOARD_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

function validBoardUrl(url) {
  var text = typeof url === "string" ? url.trim() : ""
  var match = BOARD_URL_RE.exec(text)
  if (!match) return false
  var port = parseInt(match[3], 10)
  return port >= 1 && port <= 65535
}

function boardBase(url) { return validBoardUrl(url) ? String(url).trim().replace(/\/+$/, "") : "" }

function boardIdOk(kind, id) {
  var prefix = BOARD_KINDS[kind]
  if (!prefix || typeof id !== "string" || id.length < prefix.length + 2 || id.length > 70) return false
  if (id.slice(0, prefix.length + 1) !== prefix + "-") return false
  return /^[0-9a-f]+$/.test(id.slice(prefix.length + 1))
}

// One exact value the board gave (an option value): kept as is, never cleaned.
function boardValueOk(value) {
  return typeof value === "string" && value.length > 0 && value.length <= BOARD_OPTION_VALUE_MAX &&
    !BOARD_CONTROL_RE.test(value)
}

function boardField(raw) {
  if (!raw || typeof raw !== "object") return null
  var name = typeof raw.name === "string" ? raw.name : ""
  if (!BOARD_FIELD_RE.test(name) || boardUnsafeField(name)) return null
  var field = { name: name, label: clip(raw.label, 80), required: raw.required !== false, type: "unsupported" }
  if (raw.type === "boolean") {
    field.type = "boolean"
  } else if (raw.type === "text" && raw.multiline !== true) {
    field.type = "text"
    var max = Number(raw.maxLength)
    field.maxLength = isFinite(max) && max >= 1 && Math.floor(max) === max ? Math.min(max, 100000) : 0
  } else if (raw.type === "choice" && raw.multiple !== true) {
    var options = []
    var listed = Array.isArray(raw.options) ? raw.options : []
    var unreadable = listed.length > BOARD_MAX_OPTIONS
    for (var i = 0; i < listed.length && i < BOARD_MAX_OPTIONS; i++) {
      var option = listed[i]
      if (!option || !boardValueOk(option.value)) { unreadable = true; continue }
      options.push({ value: option.value, label: clip(option.label, 80) || option.value, note: clip(option.note, 200) })
    }
    // A partial option list would offer the owner a choice the board never
    // asked, so a field with any unreadable or left-out option stays
    // unanswerable here.
    if (options.length > 0 && !unreadable) {
      field.type = "choice"
      field.options = options
      field.recommended = -1
      var recommended = typeof raw.recommended === "string" ? raw.recommended : ""
      for (var r = 0; r < options.length; r++) if (options[r].value === recommended) { field.recommended = r; break }
      field.why = clip(raw.why, 300)
    }
  }
  return field
}

// One row of the board's Needs you collection, or null when it cannot be
// shown safely (unknown kind, malformed id, duplicate field name).
function boardItem(raw) {
  if (!raw || typeof raw !== "object" || !boardIdOk(raw.type, raw.id)) return null
  var fields = []
  if (raw.type === "question" && Array.isArray(raw.fields)) {
    var seen = {}
    for (var i = 0; i < raw.fields.length && fields.length < BOARD_MAX_FIELDS; i++) {
      var field = boardField(raw.fields[i])
      if (!field || seen[field.name]) continue
      seen[field.name] = true
      fields.push(field)
    }
  }
  var item = {
    key: "board:" + raw.id,
    id: raw.id,
    kind: raw.type,
    title: clip(raw.title, 240),
    manager: clip(raw.detail, 80),
    body: raw.type === "question" ? clip(raw.body, 4000) : "",
    bodyClipped: raw.type === "question" && raw.bodyClipped === true,
    grantScope: clip(raw.grantScope, 80),
    fields: fields,
    // A field the board declared but this build could not read makes the row
    // unanswerable: the panel would otherwise send a form the board never saw.
    fieldsComplete: raw.fieldsComplete !== false,
    order: Number(raw.order) || 0,
    stale: false,
    answerable: false
  }
  item.answerable = item.kind === "question" && item.grantScope === "" && item.fields.length > 0 &&
    item.fieldsComplete && item.fields.every(function(field) { return field.type !== "unsupported" })
  return item
}

function boardRows(board) {
  if (!board || board.state !== "ok" || !Array.isArray(board.items)) return []
  var rows = []
  for (var i = 0; i < board.items.length && rows.length < BOARD_MAX_ITEMS; i++) {
    var item = boardItem(board.items[i])
    if (item) rows.push(item)
  }
  rows.sort(function(a, b) { return a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) })
  return rows
}

// How many rows a read left out: what fetch.py counted as failed validation,
// plus a row this build could not turn into a row.
function boardDropped(board, rows) {
  var counted = board && typeof board === "object" ? Number(board.dropped) : 0
  var fetched = board && Array.isArray(board.items) ? board.items.length : 0
  var built = Array.isArray(rows) ? rows.length : 0
  return Math.max(0, counted || 0) + Math.max(0, fetched - built)
}

// The panel's Managers block, or null when there is nothing to show. A missing
// hofmistr and another user's board hide the section. A failed read and a read
// whose rows all failed validation keep the header so the reason and the count
// stay visible instead of looking like a board with nothing pending.
function boardSection(board) {
  if (!board || !Array.isArray(board.rows)) return null
  var state = typeof board.state === "string" ? board.state : "error"
  if (state === "missing" || state === "unauthorized") return null
  var stale = state !== "ok"
  var dropped = Math.max(0, Number(board.dropped) || 0)
  if (board.rows.length === 0 && !stale && dropped === 0) return null
  var nodes = board.rows.map(function(row) {
    var copy = {}
    for (var field in row) copy[field] = row[field]
    copy.stale = stale
    return { row: copy, depth: 0, open: true, collapsed: false, tree: false }
  })
  return { id: "board", kind: "board", name: "", rows: board.rows, nodes: nodes, count: board.rows.length,
           members: board.rows.length, collapsed: false, url: boardBase(board.url), readAt: Number(board.readAt) || 0,
           stale: stale, more: Math.max(0, Number(board.more) || 0), dropped: dropped,
           error: clip(board.error, 64), message: clip(board.message, 240) }
}

// The Managers block sits below the sessions' Needs you section, at the top
// while no session waits. The sessions' own list keeps its shape.
function withBoard(sectionList, board) {
  var out = (sectionList || []).slice()
  if (!board) return out
  if (out.length > 0 && out[0].kind === "needs") out.splice(1, 0, board)
  else out.unshift(board)
  return out
}

// A list a row carries: a plain array from JSON, or the QVariantList a QML
// delegate hands back once the row crossed its `entry` property. Both count and
// index the same way, so board code must accept the second as well.
function boardArray(value) {
  return value && typeof value === "object" && typeof value.length === "number" ? value : null
}

// The dialog's starting inputs: a recommended choice is preselected.
function boardInputs(item) {
  var inputs = {}
  var fields = item ? boardArray(item.fields) : null
  if (!fields) return inputs
  for (var i = 0; i < fields.length; i++) {
    var field = fields[i]
    if (field && field.type === "choice" && field.recommended >= 0) inputs[field.name] = field.recommended
  }
  return inputs
}

// The answer `values` object, or why it cannot be sent yet. Never carries
// board text in a reason.
function boardValues(item, inputs) {
  var fields = item ? boardArray(item.fields) : null
  if (!item || item.answerable !== true || !fields) return { ok: false, reason: "unsupported" }
  var values = {}
  for (var i = 0; i < fields.length; i++) {
    var field = fields[i]
    var input = inputs ? inputs[field.name] : undefined
    if (field.type === "text") {
      var text = typeof input === "string" ? input : ""
      if (/[\r\n]/.test(text)) return { ok: false, reason: "invalid" }
      if (field.maxLength > 0 && text.length > field.maxLength) return { ok: false, reason: "invalid" }
      if (text.trim() === "") {
        if (field.required) return { ok: false, reason: "incomplete" }
        continue
      }
      values[field.name] = text
    } else if (field.type === "boolean") {
      if (typeof input !== "boolean") {
        if (field.required) return { ok: false, reason: "incomplete" }
        continue
      }
      values[field.name] = input
    } else if (field.type === "choice") {
      if (input === undefined || input === null) {
        if (field.required) return { ok: false, reason: "incomplete" }
        continue
      }
      if (typeof input !== "number") return { ok: false, reason: "invalid" }
      var index = input
      if (!isFinite(index) || Math.floor(index) !== index || index < 0 || index >= field.options.length)
        return { ok: false, reason: "invalid" }
      values[field.name] = field.options[index].value
    } else {
      return { ok: false, reason: "unsupported" }
    }
  }
  return { ok: true, values: values }
}

// UTF-8 bytes as lower-case hex: a short answer travels to the floating
// terminal as one hex word, never as shell text. A long answer uses the
// 0600-file path instead (see Service.answerBoard).
function utf8Hex(value) {
  var text = String(value === undefined || value === null ? "" : value)
  var out = ""
  function byte(n) { return (n < 16 ? "0" : "") + n.toString(16) }
  for (var i = 0; i < text.length; i++) {
    var cp = text.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff) {
      var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00)
        i++
      } else cp = 0xfffd
    } else if (cp >= 0xdc00 && cp <= 0xdfff) cp = 0xfffd
    if (cp < 0x80) out += byte(cp)
    else if (cp < 0x800) out += byte(0xc0 | (cp >> 6)) + byte(0x80 | (cp & 0x3f))
    else if (cp < 0x10000)
      out += byte(0xe0 | (cp >> 12)) + byte(0x80 | ((cp >> 6) & 0x3f)) + byte(0x80 | (cp & 0x3f))
    else
      out += byte(0xf0 | (cp >> 18)) + byte(0x80 | ((cp >> 12) & 0x3f)) + byte(0x80 | ((cp >> 6) & 0x3f)) + byte(0x80 | (cp & 0x3f))
  }
  return out
}

// --- Sections --------------------------------------------------------------

function needsOrder(a, b) {
  var wa = a.waitingSince || 0, wb = b.waitingSince || 0
  if (wa && wb && wa !== wb) return wa - wb
  if (wa && !wb) return -1
  if (!wa && wb) return 1
  if (a.title !== b.title) return a.title < b.title ? -1 : 1
  return a.key < b.key ? -1 : 1
}

function rowOrder(a, b) {
  var oa = STATE_ORDER[a.ownerState], ob = STATE_ORDER[b.ownerState]
  if (oa !== ob) return oa - ob
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
  return a.key < b.key ? -1 : 1
}

// Group names in display order: Inbox, then the stored order, then any other
// group a session carries, alphabetically. `layout.groups` also keeps empty
// groups the owner created here.
function groupNames(rows, layout) {
  var names = [INBOX]
  var stored = (layout && layout.groups) || []
  function has(name) {
    for (var i = 0; i < names.length; i++) if (sameGroup(names[i], name)) return true
    return false
  }
  for (var i = 0; i < stored.length; i++) {
    var c = checkGroupName(stored[i])
    if (c.ok && !has(c.name)) names.push(c.name)
  }
  var extra = []
  for (var j = 0; j < rows.length; j++) {
    var gname = groupOf(rows[j])
    if (!has(gname)) { names.push(gname); extra.push(gname) }
  }
  var head = names.slice(0, names.length - extra.length)
  extra.sort(function(a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1 })
  return head.concat(extra)
}

// Sub-session trees. A row whose `spawned_by` names a row that is present
// folds under it. The manager resolves on the same host first: an identical
// session id can reach on two targets, and each copy then folds under its
// own manager instead of vanishing. A parent on another host still counts
// (sessions are merged across hosts), a self-parent and an unknown parent
// (an orphan) stay top-level rows. A chain that loops back on itself can
// never anchor: the loop detection walks the row's own chain and cuts only
// the links of that loop, so a tail into a cycle still attaches normally.
// The fold is closed by default and opens in place; explicit folds live in
// layout.collapsed under the sub id. The top-level sort follows the calling
// section (`needsOrder` keeps the oldest wait first in Needs you).
function buildTrees(rows, collapsed, order) {
  var cmp = typeof order === "function" ? order : rowOrder
  var snap = rows.slice(), byId = {}, byHostId = {}, top = []
  for (var i = 0; i < snap.length; i++) {
    // Copy the snapshot: one section listing only children still names the
    // parent, and copying keeps one section from rewriting another.
    var src = snap[i]
    var r = {}
    for (var f in src) r[f] = src[f]
    if (r.parentId === undefined) r.parentId = parentIdOf(r)
    r.children = []
    r.descendants = 0
    // Pending counts read the hidden rows only: a folded title shows how
    // many of its sub-sessions need the owner or broke, not itself.
    r.needsDown = 0
    r.problemDown = 0
    r.worstDown = r.ownerState
    r.parentRow = null
    snap[i] = r
    if (!byId[r.id]) byId[r.id] = r
    byHostId[r.host + "\0" + r.id] = r
  }
  rows = snap
  // The manager for a row: same host first, then the first match. The
  // copy map is keyed by row key, so a duplicated session id on two
  // targets lists both copies instead of dropping one.
  function findParent(r) {
    if (!r.parentId || r.parentId === r.id) return null
    return byHostId[r.host + "\0" + r.parentId] || byId[r.parentId] || null
  }
  // Attach rows to their parents. A row joins only once its parent is
  // placed, so the parent chain anchors head-first. Unknown parents
  // (orphans) and self-parents stay top-level; a chain that loops back
  // on itself cuts only the links of that loop, so every row of it stays
  // top-level while a tail into the loop attaches normally.
  var placed = {}
  function attach(r) {
    if (placed[r.key]) return
    var p = findParent(r)
    if (!p || p === r) { r.parentId = ""; placed[r.key] = true; top.push(r); return }
    // Loop back: the parent chain returns to this row (or repeats a row),
    // so the links of that loop cannot nest. Cut exactly the loop links:
    // the rows from the first index of the repeated row onward. Rows the
    // walk passed before reaching the loop are a tail into the cycle and
    // attach normally once the loop links are top-level.
    var seen = {}
    seen[r.key] = 0
    var chain = [r]
    var badAt = -1
    for (var q = p; q; q = q.parentRow || findParent(q)) {
      if (q === r) { badAt = 0; break }
      if (seen[q.key] !== undefined) { badAt = seen[q.key]; break }
      seen[q.key] = chain.length
      chain.push(q)
      if (q.parentRow) continue
      if (!findParent(q)) break
    }
    if (badAt >= 0) {
      for (var m = badAt; m < chain.length; m++)
        if (!placed[chain[m].key]) {
          chain[m].parentId = ""
          placed[chain[m].key] = true
          top.push(chain[m])
        }
      if (!placed[r.key]) attach(r)
      return
    }
    if (!placed[p.key]) attach(p)
    if (!placed[p.key]) { r.parentId = ""; placed[r.key] = true; top.push(r); return }
    for (var a = p; a; a = a.parentRow) {
      a.descendants++
      if (r.ownerState === "needs") a.needsDown++
      if (r.ownerState === "problem") a.problemDown++
    }
    r.parentRow = p
    p.children.push(r)
    placed[r.key] = true
  }
  for (var j = 0; j < rows.length; j++) attach(rows[j])
  // A stored `false` opens only the row whose key names it: children
  // settle first so an open manager shows their own folds, then this
  // row reads its own stored key.
  function settle(n) {
    n.children.sort(rowOrder)
    for (var w = 0; w < n.children.length; w++) settle(n.children[w])
    var c = collapsed[subCollapseId(n)]
    n.treeCollapsed = c === undefined ? n.children.length > 0 : c === true
    var worst = n.ownerState
    for (var w = 0; w < n.children.length; w++) {
      if (STATE_ORDER[n.children[w].worstDown] < STATE_ORDER[worst]) worst = n.children[w].worstDown
    }
    n.worstDown = worst
  }
  for (var k = 0; k < top.length; k++) settle(top[k])
  top.sort(cmp)
  return top
}

// A visible tree item: the parent row, then its open children recursively.
// A collapsed parent still lists its row, with the folded count. `tree`
// marks a section that holds a tree: only those rows reserve the fold
// marker slot, so a flat section keeps the rows where they were on main.
function treeItems(top) {
  var items = []
  // A child's row object carries its own fold marker and depth from
  // its parent; the marker is read through `node.collapsed`, so nodes
  // under a folded parent still mark their own sub-folds correctly.
  function shownKids(self) {
    return (self.children || []).filter(function(c) { return c.parentRow === self })
  }
  function walk(self, depth) {
    var kids = shownKids(self)
    // A child is listed under the parent only when the parent row
    // displays its open fold; a displayed row never sits under two
    // parents, Android parity (foldSections pushes each child once,
    // under its parent).
    var shut = kids.length > 0 && self.treeCollapsed
    items.push({ row: self, depth: depth, collapsed: shut, tree: false })
    if (shut) return
    for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1)
  }
  for (var t = 0; t < top.length; t++) {
    var root = top[t]
    // A child of the shared tree renders under its parent, which lives
    // in the parent's section; here only roots and orphans render
    // (Android foldSections pushes a child only under its parent). A
    // child whose parent is folded still lists in its own section when
    // the parent's section does not display the fold (collapsed away or
    // lifted out): `byKey` then lacks the parent and the child is a root.
    if (root.parentRow && root.parentRow.key) continue
    walk(root, 0)
  }
  var tree = items.some(function(n) { return n.depth > 0 || n.collapsed })
  for (var j = 0; j < items.length; j++) items[j].tree = tree
  return items
}

function sectionNodes(list, cross) {
  var rows = list || []
  // With a shared cross-section tree the section renders the shared
  // copy of each member: a root renders in its own section, a child
  // renders under its manager there. A member missing from the tree
  // (its section is collapsed, or the row was filtered out) stays a
  // depth-0 row of its own section, so no row is ever dropped.
  if (cross && cross.byKey) {
    var show = []
    var seen = {}
    for (var m = 0; m < rows.length; m++) {
      var shared = cross.byKey[rows[m].key]
      // A missing member is not folded anywhere: list the row itself.
      if (!shared) {
        if (seen[rows[m].key]) continue
        seen[rows[m].key] = true
        var alone = {}
        for (var f in rows[m]) alone[f] = rows[m][f]
        alone.parentRow = null
        alone.children = []
        alone.treeCollapsed = false
        show.push(alone)
        continue
      }
      if (seen[shared.key]) continue
      seen[shared.key] = true
      if (shared.parentRow && shared.parentRow.key) continue
      show.push(shared)
    }
    return treeItems(show)
  }
  throw new Error("sectionNodes requires the shared cross-section tree")
}

function sections(rows, view, layout) {
  var collapsed = (layout && layout.collapsed) || {}
  // A query disables the fold (Android passes fold=false while the
  // query is not blank, SubSessions.kt:125): every hit stays in its
  // own section, so Needs-you exclusion aside nothing hides a hit.
  var searching = !!((layout && layout.searchOpen) || (layout && layout.query))
  var needing = [], rest = []
  for (var i = 0; i < rows.length; i++) (rows[i].ownerState === "needs" ? needing : rest).push(rows[i])
  needing.sort(needsOrder)
  var out = []
  // Needs you never folds (Android folds group sections only): every
  // waiting session is its own depth-0 row in waiting order, with its
  // sub-session count as an annotation from the full tree.
  if (needing.length > 0) {
    var needCounts = {}
    var needTree = buildTrees(rows.slice(), collapsed, needsOrder)
    // Every waiting row annotates its count, like Android reads
    // tree.children(key): a waiting worker with its own waiting child
    // counts it too, not only top-level managers.
    for (var t = 0; t < needTree.length; t++) {
      var stack = [needTree[t]]
      while (stack.length > 0) {
        var n = stack.pop()
        needCounts[n.key] = n.descendants
        for (var k = 0; k < n.children.length; k++) stack.push(n.children[k])
      }
    }
    var needNodes = needing.map(function(r) {
      var c = {}
      for (var f in r) c[f] = r[f]
      c.descendants = needCounts[r.key] || 0
      return { row: c, depth: 0, open: true, collapsed: false, tree: false }
    })
    out.push({ id: NEEDS_YOU, kind: "needs", name: "", rows: needing, nodes: needNodes,
               count: needing.length, members: needing.length, collapsed: false })
  }

  if (view === "state") {
    var order = ["working", "idle", "problem", "nostate", "ended"]
    // One tree over all displayable rows, so a worker folds under its
    // manager wherever the manager is listed (port of Android
    // SubSessions.kt:96-132 foldSections, which runs on the displayed
    // sections after the Needs-you lift). Rows of a collapsed section
    // can neither host nor receive a fold (Android
    // SubSessions.kt:109-110, 129-130); a child whose parent is not
    // displayed stays top-level in its own section. A section the fold
    // emptied is dropped (Android SubSessions.kt:132); kept sections
    // count their shown rows (Android GroupSections.kt:70 reads the
    // post-fold rows).
    var stateTree = foldSectionsAcross(rest, collapsed, "state", searching)
    for (var s = 0; s < order.length; s++) {
      var list = rest.filter(function(r) { return r.ownerState === order[s] }).sort(rowOrder)
      if (list.length === 0) continue
      var sid = "state:" + order[s]
      if (collapsed[sid]) {
        var shutNodes = list.map(function(r) { return { row: r, depth: 0, collapsed: false, tree: false } })
        out.push({ id: sid, kind: "state", state: order[s], name: "", rows: list, nodes: shutNodes,
                   count: list.length, members: list.length, collapsed: true })
        continue
      }
      var stateNodes = sectionNodes(list, stateTree)
      if (stateNodes.length === 0) continue
      out.push({ id: sid, kind: "state", state: order[s], name: "", rows: stateNodes.map(function(n) { return n.row }), nodes: stateNodes,
                 count: stateNodes.length, members: list.length, collapsed: false })
    }
    return out
  }

  var names = groupNames(rows, layout)
  // One tree over all displayable rows, so a worker folds under its
  // manager wherever the manager is listed (port of Android
  // SubSessions.kt:96-132 foldSections: `placed` holds the rows of all
  // non-collapsed sections). A section the fold emptied is dropped,
  // except Inbox and the owner's own groups, which stay with their
  // header and a 0 count: a session needs an always-visible place it
  // can be moved into. Owned groups are read case-insensitively like
  // the membership match below. A header counts the section's shown
  // rows (Android GroupSections.kt:70 reads the post-fold rows).
  var groupTree = foldSectionsAcross(rest, collapsed, "groups", searching)
  for (var g = 0; g < names.length; g++) {
    var members = rest.filter(function(r) { return sameGroup(groupOf(r), names[g]) }).sort(rowOrder)
    var gid = "group:" + names[g].toLowerCase()
    var isInbox = sameGroup(names[g], INBOX)
    var ownedGroup = isInbox || ((layout && layout.groups) || []).some(function(n) { return sameGroup(n, names[g]) })
    // A collapsed section keeps its header so the owner can open it
    // again; its rows hide behind the header. The shared tree renders
    // members anchored under a parent of another section there; the
    // filter below drops the section left with no shown row.
    if (collapsed[gid]) {
      var shutMembers = members.map(function(r) { return { row: r, depth: 0, collapsed: false, tree: false } })
      out.push({ id: gid, kind: "group", name: names[g], inbox: isInbox, rows: members, nodes: shutMembers,
                 count: members.length, members: members.length, collapsed: true })
      continue
    }
    var nodes = sectionNodes(members, groupTree)
    if (nodes.length === 0) {
      // Inbox and the owner's own groups show even when empty, so a
      // session can be moved into them. A kept emptied section counts
      // its shown rows, so it shows 0; `members` keeps the section's
      // own rows, so removal only targets a group with no sessions.
      if (!ownedGroup) continue
      out.push({ id: gid, kind: "group", name: names[g], inbox: isInbox, rows: [], nodes: [],
                 count: 0, members: members.length, collapsed: false })
      continue
    }
    out.push({ id: gid, kind: "group", name: names[g], inbox: isInbox,
               rows: nodes.map(function(n) { return n.row }), nodes: nodes, members: members.length,
               count: nodes.length, collapsed: false })
  }
  return out
}

// One sub-session tree over all displayable rows: Android foldSections
// (pohunek-companion-android SubSessions.kt:96-132) builds `placed` from
// the rows of the sections open in the current view, so a child shows
// under its parent wherever the parent is listed. Rows of a section
// collapsed in this view can neither host nor receive a fold; Needs-you
// rows are never passed in. A search disables the fold (Android passes
// fold=false while the query is not blank, SubSessions.kt:125), so
// nothing hides a hit.
function foldSectionsAcross(rows, collapsed, view, noFold) {
  var shown = [], byKey = {}
  for (var i = 0; i < rows.length; i++) {
    // Rows of a section collapsed in this view can neither host nor
    // receive a fold (Android foldSections skips collapsed sections,
    // SubSessions.kt:129-130); Needs-you rows stay lifted.
    var sid = view === "state" ? "state:" + rows[i].ownerState
      : "group:" + String(groupOf(rows[i])).toLowerCase()
    if (collapsed && collapsed[sid]) continue
    if (rows[i].ownerState === "needs") continue
    shown.push(rows[i])
  }
  // While a search disables the fold the tree stays per-row: children
  // never attach under a parent of another section, so every hit stays
  // a top-level row of its own section. The sub-session count still
  // reads the tree over the same shown rows (Android plain() counts
  // tree.children(key), SubSessions.kt:112), so a manager keeps its
  // "N sub-sessions" annotation while the fold itself stays off.
  if (noFold === true) {
    var full = buildTrees(shown, collapsed || {}, rowOrder)
    var counts = {}
    for (var u = 0; u < full.length; u++) {
      var pile = [full[u]]
      while (pile.length > 0) {
        var v = pile.pop()
        counts[v.key] = v.descendants
        for (var k = 0; k < v.children.length; k++) pile.push(v.children[k])
      }
    }
    for (var t = 0; t < shown.length; t++) {
      var alone = {}
      for (var f in shown[t]) alone[f] = shown[t][f]
      alone.children = []
      alone.parentRow = null
      alone.treeCollapsed = false
      alone.descendants = counts[shown[t].key] || 0
      byKey[shown[t].key] = alone
    }
    return { byKey: byKey, noFold: true }
  }
  var tree = buildTrees(shown, collapsed || {}, rowOrder)
  for (var t = 0; t < tree.length; t++) {
    var stack = [tree[t]]
    while (stack.length > 0) {
      var n = stack.pop()
      byKey[n.key] = n
      for (var k = 0; k < n.children.length; k++) stack.push(n.children[k])
    }
  }
  return { byKey: byKey }
}

// One tree over all rows, Needs you included (Android counts the Needs
// you rows through the same tree, SubSessions.kt:126-132): the union of
// the live `sub:` keys for the fold map (see Service.qml toggleSub), so
// toggling one fold never prunes the stored open fold of a manager that
// waits in Needs you.
function foldTree(rows, collapsed) {
  return buildTrees(rows || [], collapsed || {}, rowOrder)
}

// Header and row entries in display order, for keyboard navigation.
function flatten(sectionList) {
  var items = []
  for (var i = 0; i < sectionList.length; i++) {
    var sec = sectionList[i]
    items.push({ type: "header", section: sec, key: "h:" + sec.id })
    if (sec.collapsed) continue
    var nodes = sec.nodes || (sec.rows || []).map(function(r) { return { row: r, depth: 0, open: true, collapsed: false } })
    for (var j = 0; j < nodes.length; j++) {
      var n = nodes[j]
      n.row.treeHere = !!n.tree
      items.push({ type: "row", row: n.row, depth: n.depth, node: n, section: sec, key: "r:" + n.row.key })
    }
  }
  return items
}

// --- Bar badge (pohunek-companion core/tray_summary.rs) --------------------

function summary(rows, installed, reachableHosts) {
  var c = { needs: 0, working: 0, idle: 0, problem: 0, nostate: 0, ended: 0, live: 0 }
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].stale) continue
    c[rows[i].ownerState]++
    if (rows[i].ownerState !== "ended") c.live++
  }
  var state
  if (!installed) state = "missing"
  else if (reachableHosts === 0) state = "offline"
  else if (c.needs > 0) state = "needs"
  else if (c.problem > 0) state = "problem"
  else if (c.working > 0) state = "working"
  else if (c.live > 0) state = "idle"
  else state = "empty"
  c.state = state
  return c
}

// Sessions that turned "needs you" (or a runtime problem) since the last
// snapshot. The first snapshot is a baseline, not news.
function newAttention(previous, rows) {
  if (!previous) return []
  var out = []
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r.stale || (r.ownerState !== "needs" && r.ownerState !== "problem")) continue
    if (previous[r.key] === r.ownerState) continue
    out.push(r)
  }
  return out
}

function stateIndex(rows) {
  var map = {}
  for (var i = 0; i < rows.length; i++) if (!rows[i].stale) map[rows[i].key] = rows[i].ownerState
  return map
}

// --- Get started card -----------------------------------------------------

// The assistant's own preference order (pohunek assistant/src/launch.rs).
var ASSISTANT_RANK = ["pohunek-assistant", "codex", "claude", "hermes"]

// Agents that can run the onboard session, from `host inspect local --json`:
// available, not refused by the version policy and not shell-based, the rule
// of pohunek's assistant/src/host.rs, in the assistant's preference order.
// pohunek-onboard is the profile tools/onboard writes for automatic mode, so
// it is never offered as the agent that runs onboarding.
var ONBOARD_PROFILE = "pohunek-onboard"
function onboardAgents(inspect) {
  var runtimes = inspect && Array.isArray(inspect.runtimes) ? inspect.runtimes : []
  var out = []
  for (var i = 0; i < runtimes.length && out.length < 50; i++) {
    var r = runtimes[i]
    if (!r || !validSessionId(r.agent) || r.available !== true || r.supported === false) continue
    if (r.agent === "shell" || r.agent_base === "shell" || r.agent === ONBOARD_PROFILE || out.indexOf(r.agent) >= 0) continue
    out.push(r.agent)
  }
  function rank(a) { var k = ASSISTANT_RANK.indexOf(a); return k < 0 ? ASSISTANT_RANK.length : k }
  return out.sort(function(a, b) { return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0) })
}

// Whether the onboarding record tools/onboard wrote names the session it
// started and Undo onboarding has not completed. A record without a session is
// a run whose session never started; an undone run counts as no run.
function onboardingRecordLaunched(text) {
  var doc = null
  try { doc = JSON.parse(String(text || "")) } catch (e) { return false }
  return !!doc && typeof doc === "object" && doc.schema === 1 && validSessionId(doc.session_id)
    && (doc.undone_at === undefined || doc.undone_at === null)
}

// State of the Get started card. facts: { installed, recordPresent (an
// onboarding record that names its session, see onboardingRecordLaunched),
// dismissed (Not now), again (Run onboarding again), rows }. An onboard session is a live row of this machine whose
// `onboard.mode` is set and whose agent has not set `onboard.state=done`;
// it wins over every other fact except a missing pohunek.
//
// An interrupted run is a recorded run whose newest onboard row ended because
// the session was lost or failed, without the agent marking it done; a row that
// ended normally (stopped or done) is a finished run.
function onboardingCard(facts) {
  var f = facts || {}
  if (!f.installed) return { state: "missing", target: "" }
  var rows = f.rows || [], running = null, last = null
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r.host !== "local" || r.stale || !r.onboardMode) continue
    if (!last || r.updatedAt > last.updatedAt) last = r
    if (r.ownerState === "ended" || r.onboardState === "done") continue
    if (!running || r.updatedAt > running.updatedAt) running = r
  }
  if (running) return { state: "running", target: running.target }
  if (f.again) return { state: "ready", target: "" }
  if (f.dismissed) return { state: "dismissed", target: "" }
  if (f.recordPresent && last && last.onboardState !== "done" && (last.runtimeState === "lost" || last.state === "failed"))
    return { state: "interrupted", target: last.target, resumable: !!last.resumable }
  if (f.recordPresent) return { state: "done", target: "" }
  return { state: "ready", target: "" }
}

// The core version tools/onboard needs for Automatic mode, read from
// tools/onboard.versions (the file tools/onboard sources). "" when absent.
function onboardRequirement(text) {
  var m = /^AUTO_VERSION="(\d+\.\d+\.\d+)"$/m.exec(String(text || ""))
  return m ? m[1] : ""
}

// --- New session: blocked-dialog timeout ------------------------------------

// `session new --input-stdin` fails with session_input_not_ready and rolls the
// session back. Core 0.44 words the blocked case as "waits on a dialog that
// needs an answer"; every other message (a slow start, and older cores, which
// print only "last activity: blocked" next to the startup-grace hint) is plain.
var BLOCKED_INPUT_MARKER = "waits on a dialog that needs an answer (last activity: blocked)"
function newSessionFailure(err) {
  if (err && err.code === "session_input_not_ready" && typeof err.msg === "string"
      && err.msg.indexOf(BLOCKED_INPUT_MARKER) >= 0) return "blocked_dialog"
  return "plain"
}

// --- Pickers ---------------------------------------------------------------

function projects(rows, recent) {
  var seen = {}, list = []
  for (var i = 0; i < rows.length; i++) {
    var p = rows[i].project
    if (p && !seen[p]) { seen[p] = true; list.push(p) }
  }
  list.sort(function(a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1 })
  var rec = (recent || []).filter(function(p) { return seen[p] }).slice(0, 3)
  return { recent: rec, all: list }
}

function ageParts(nowMs, thenMs) {
  if (!thenMs) return { key: "", count: 0 }
  var sec = Math.max(0, Math.floor((nowMs - thenMs) / 1000))
  if (sec < 45) return { key: "age.now", count: 0 }
  var min = Math.round(sec / 60)
  if (min < 60) return { key: "age.minutes", count: min }
  var hours = Math.round(min / 60)
  if (hours < 48) return { key: "age.hours", count: hours }
  return { key: "age.days", count: Math.round(hours / 24) }
}

function pushRecent(list, value, limit) {
  var out = [value]
  for (var i = 0; i < (list || []).length && out.length < (limit || 8); i++) if (list[i] !== value) out.push(list[i])
  return out
}

// --- Fuzzy search ----------------------------------------------------------

// Lists longer than this get a fuzzy search field instead of a plain list.
var FUZZY_THRESHOLD = 8

function isWordStart(t, i) {
  if (i === 0) return true
  var before = t[i - 1]
  return /[\s_\-.\/:]/.test(before) || (before === before.toLowerCase() && t[i] !== t[i].toLowerCase())
}

// Subsequence match of `query` in `text`, scored like fzf-lite: consecutive
// characters, word starts and an early first match score higher. -1 when the
// query is not a subsequence.
function fuzzyScore(query, text) {
  var q = String(query || "").toLowerCase().replace(/\s+/g, "")
  var t = String(text || "")
  var lower = t.toLowerCase()
  if (q === "") return 0
  var score = 0, ti = 0, prev = -2, first = -1
  for (var qi = 0; qi < q.length; qi++) {
    var found = lower.indexOf(q[qi], ti)
    if (found < 0) return -1
    // Prefer a later occurrence that starts a word, unless this one continues
    // the previous match.
    if (found !== prev + 1) {
      for (var w = found; w >= 0 && w < lower.length; w = lower.indexOf(q[qi], w + 1)) {
        if (isWordStart(t, w)) { found = w; break }
      }
    }
    if (first < 0) first = found
    var bonus = 1
    if (found === prev + 1) bonus += 5
    if (isWordStart(t, found)) bonus += 4
    score += bonus
    prev = found
    ti = found + 1
  }
  if (lower.indexOf(q) >= 0) score += 10
  if (lower === q) score += 20
  return score - Math.min(first, 10) * 0.5 - lower.length * 0.01
}

// items: [{ label, ... }] → best matches first (stable for equal scores).
function fuzzyFilter(items, query, limit) {
  var q = String(query || "").trim()
  var list = items || []
  if (q === "") return list.slice(0, limit || list.length)
  var scored = []
  for (var i = 0; i < list.length; i++) {
    var hay = list[i].label + (list[i].detail ? " " + list[i].detail : "")
    var sc = fuzzyScore(q, hay)
    if (sc >= 0) scored.push({ item: list[i], score: sc, index: i })
  }
  scored.sort(function(a, b) { return b.score - a.score || a.index - b.index })
  return scored.slice(0, limit || scored.length).map(function(s) { return s.item })
}

if (typeof module !== "undefined") {
  module.exports = {
    clip: clip, validSessionId: validSessionId, validHost: validHost, validTarget: validTarget,
    ownerState: ownerState, trackClocks: trackClocks, workBadge: workBadge, checkGroupName: checkGroupName,
    groupOf: groupOf, buildRows: buildRows, applyFilters: applyFilters, sections: sections, flatten: flatten,
    summary: summary, newAttention: newAttention, stateIndex: stateIndex, projects: projects,
    groupNames: groupNames, ageParts: ageParts, pushRecent: pushRecent, filterCount: filterCount,
    fuzzyScore: fuzzyScore, fuzzyFilter: fuzzyFilter, FUZZY_THRESHOLD: FUZZY_THRESHOLD,
    validBoardUrl: validBoardUrl, boardBase: boardBase, boardIdOk: boardIdOk, boardItem: boardItem,
    boardRows: boardRows, boardSection: boardSection, boardDropped: boardDropped, withBoard: withBoard, boardInputs: boardInputs,
    boardValues: boardValues, utf8Hex: utf8Hex,
    onboardAgents: onboardAgents, onboardingCard: onboardingCard, onboardingRecordLaunched: onboardingRecordLaunched,
    onboardRequirement: onboardRequirement, newSessionFailure: newSessionFailure,
    parentIdOf: parentIdOf, subCollapseId: subCollapseId, subOpenMap: subOpenMap, pruneFoldState: pruneFoldState, liveSubKeys: liveSubKeys, buildTrees: buildTrees, sectionNodes: sectionNodes, foldTree: foldTree,
    INBOX: INBOX, NEEDS_YOU: NEEDS_YOU
  }
}
