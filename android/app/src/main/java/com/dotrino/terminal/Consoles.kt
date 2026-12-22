package com.dotrino.terminal

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.dotrino.sdk.Delegation
import com.dotrino.sdk.PhoneIdentity
import com.dotrino.sdk.Profile
import com.dotrino.sdk.webrtc.WebRtcDirect
import com.dotrino.sdk.DotrinoNetwork
import com.dotrino.sdk.Mailbox
import com.dotrino.sdk.ProxyConnection
import com.dotrino.sdk.RemoteAgent
import com.dotrino.terminal.term.Terminal
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** A machine of the account running the terminal agent, as the list shows it. */
data class Machine(val pubkey: String, val label: String) {
    /** `AB12-CD34`: the id `dotrino-vault members` shows for it. */
    val id: String get() = Delegation.keyLabel(pubkey)
}

/** Who has a console's size: the screen that chose it with ⤢, or else the last one that attached. */
data class SizeBy(val origin: String?, val device: String?, val tag: String?)

/** A console open on a machine (the agent's `consoles` list): the same fields the PWA reads. */
data class ConsoleInfo(
    val id: String, val n: Int, val title: String, val origin: String?,
    val cols: Int, val rows: Int, val viewers: Int, val watchers: Int,
    /** A window of the machine itself is showing it. */
    val watchedLocally: Boolean,
    val sizeBy: SizeBy?, val lastActive: Long,
    /** Something is working in it now (the agent says it, ≥ 0.17: its title or screen keeps changing). */
    val busy: Boolean = false,
    /** It finished (or rang the bell) and nobody has looked at it yet. */
    val doneAt: Long? = null,
    /** The device of each one watching it (null for a window of the machine itself). */
    val watcherDevices: List<String?> = emptyList(),
    /** The folder its shell is in now (agent ≥ 0.22, Linux); null when the machine does not say. */
    val cwd: String? = null,
    /** `user@host` of the machine it runs on, as a shell's prompt says it (agent ≥ 0.24). */
    val host: String? = null,
    /** What it is about, written by the person (agent ≥ 0.36); null when the machine keeps no notes. */
    val note: String? = null,
    /** The task in progress, set by the program running inside (agent ≥ 0.37): read and removed here, never edited. */
    val task: String? = null,
) {
    /** What the panel says of «what it is about»: the first line of the task, or of the note. */
    val aboutLine: String? get() = listOfNotNull(task, note).flatMap { it.lines() }.map { it.trim() }.firstOrNull { it.isNotEmpty() }

    enum class Activity { IDLE, BUSY, DONE }
    val activity: Activity get() = if (busy) Activity.BUSY else if (doneAt != null) Activity.DONE else Activity.IDLE
}

/**
 * Did a console JUST finish? It was already in the list and its `doneAt` is another. One that shows
 * up already finished (opening the app) is not news. It decides when the trino sounds: the same rule
 * as the desktop, and what the PWA does.
 */
fun justDone(before: List<ConsoleInfo>, now: List<ConsoleInfo>): Boolean {
    val was = before.associate { it.id to it.doneAt }
    return now.any { it.doneAt != null && was.containsKey(it.id) && was[it.id] != it.doneAt }
}

/** What a [Consoles.Tab] needs from its session. An interface so the protocol can be tested without a network. */
/** How much of an image travels in one piece, before base64 (the proxy cuts messages at 1 MB). */
const val FILE_CHUNK = 96 * 1024
/** The agent's reasons for not keeping an image (agent/uploads.js). */
val IMAGE_FAILS = setOf("not-image", "too-big", "bad-file", "no-uploads", "file-failed")
/** The agent's reasons for not sending a file of the machine (agent/downloads.js, `fetch` in agent/index.js). */
val FETCH_FAILS = setOf("no-file", "is-dir", "not-file", "too-big", "no-read", "no-cwd", "changed", "bad-fetch", "fetch-failed")
/** The most a file brought from the machine weighs (FETCH_MAX of agent/downloads.js). */
const val FETCH_MAX = 50L * 1024 * 1024

/** A file of the machine, brought whole: [path] is where it is there, [name] its name. */
class Fetched(val name: String, val path: String, val bytes: ByteArray)

/** Too big for the server, with no direct channel nor mailbox (`Mailbox` of dotrino-native). */
const val NEEDS_DIRECT = "needs-direct-or-config"

/** Why a piece could not leave: too big for the server, or the connection dropped. */
private fun sendProblem(e: Exception) = if ((e as? Mailbox.MailboxError)?.code == NEEDS_DIRECT) NEEDS_DIRECT else "lost"

/**
 * Why the machine turned this phone away (`missing-cap`, `blocked`, `not-in-record`…), or null if [e]
 * is something else. A greeting's refusal arrives with the code `refused` and an open session's with
 * the agent's own; in both the reason is what follows `unauthorized: ` (dotrino-remote-agent).
 */
fun refusalOf(e: Throwable): String? {
    if (e !is RemoteAgent.RemoteAgentError || e.code !in setOf("refused", "unauthorized", "blocked")) return null
    val said = e.message.orEmpty()
    if (!said.startsWith("unauthorized: ")) return null
    return said.removePrefix("unauthorized: ").substringBefore(' ').ifEmpty { null }
}

/** Refusals only the vault can undo: trying again by itself would ask forever. */
val FINAL_REFUSALS = setOf("missing-cap", "blocked")

fun refusalText(why: String): String = when (why) {
    "missing-cap" -> t("err.missingCap")
    "blocked" -> t("err.blocked")
    else -> t("err.unauthorized", "why" to why)
}

/** What the user reads of an error (the PWA's `errorText`): by its code; one without it, as it comes. */
fun errorText(e: Throwable): String {
    refusalOf(e)?.let { return refusalText(it) }
    if ((e as? RemoteAgent.RemoteAgentError)?.code == "unknown-session") return t("err.unknownSession")
    return e.message ?: e.toString()
}

interface Channel {
    fun send(payload: JsonObject)
    fun onMessage(l: (JsonObject) -> Unit): () -> Unit
    fun onError(l: (Exception) -> Unit): () -> Unit
    fun close()
}

fun RemoteAgent.Session.channel(): Channel = object : Channel {
    override fun send(payload: JsonObject) = this@channel.send(payload)
    override fun onMessage(l: (JsonObject) -> Unit) = this@channel.onMessage(l)
    override fun onError(l: (Exception) -> Unit) = this@channel.onError { l(it) }
    override fun close() = this@channel.close()
}

/** Reads one console of the agent's list (or of `attached` / `meta`). */
fun consoleOf(o: JsonObject): ConsoleInfo? {
    fun str(k: String, from: JsonObject = o) = (from[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
    fun int(k: String) = (o[k] as? JsonPrimitive)?.intOrNull ?: 0
    val id = str("id") ?: return null
    val by = (o["sizeBy"] as? JsonObject)?.let {
        SizeBy(str("origin", it), str("device", it), str("tag", it))
    }
    return ConsoleInfo(
        id, int("n"), str("title").orEmpty(), str("origin"), int("cols"), int("rows"), int("viewers"),
        (o["watchers"] as? JsonArray)?.size ?: 0,
        (o["watchers"] as? JsonArray).orEmpty().any { ((it as? JsonObject)?.get("origin") as? JsonPrimitive)?.content == "local" },
        by, (o["lastActive"] as? JsonPrimitive)?.longOrNull ?: 0,
        str("activity") == "busy", (o["doneAt"] as? JsonPrimitive)?.longOrNull,
        (o["watchers"] as? JsonArray).orEmpty().map { w -> (w as? JsonObject)?.let { str("device", it) } },
        str("cwd"),
        str("host"),
        str("note"),
        str("task"),
    )
}

/**
 * The title of a console for the panel. The shell sets it as «user@host: path»; what matters is
 * the last folder, so «user@host:» goes (the machine is known) and the path is cut ON THE LEFT,
 * by whole folders, down to [max] characters. The same as the PWA (`shortTitle`).
 */
fun shortTitle(title: String, max: Int = 24): String {
    val text = Regex("""^[^\s:]+@[^\s:]+:\s*(.+)$""").find(title)?.groupValues?.get(1) ?: title
    if (text.length <= max) return text
    val parts = text.split('/').toMutableList()
    var out = parts.removeAt(parts.size - 1)
    while (parts.isNotEmpty() && out.length + parts.last().length + 1 <= max - 1) out = parts.removeAt(parts.size - 1) + "/" + out
    return "…/" + if (out.length > max - 2) "…" + out.takeLast(max - 3) else out
}

/**
 * Where a console dragged in the panel goes when dropped on another: it takes THAT one's place.
 * Upwards it lands in front of it; downwards, behind it (in front of the next one, or at the end:
 * null inside). The same as the PWA's `dropTarget`. [ids]: the consoles in the panel's order.
 * Returns null when nothing moves (the same one, or one of them is gone).
 */
data class DropTarget(val before: String?)

fun dropTarget(ids: List<String>, id: String, over: String): DropTarget? {
    val from = ids.indexOf(id); val to = ids.indexOf(over)
    if (from < 0 || to < 0 || from == to) return null
    return DropTarget(if (to < from) over else ids.getOrNull(to + 1))
}

/** What the open panel says of a console, a line each (any may be missing). */
data class PanelLines(val host: String?, val dir: String?, val name: String?)

/**
 * What the open panel says of a console, each thing on ITS line: the machine (`user@host`) ALWAYS
 * and first (owner, 2026-10-07: hidden when it was the console's own, the panel no longer said
 * whose each console was), the folder, and the title the program set. A shell titles itself
 * «user@host: folder»: that machine is shown, so after an `ssh` where it went shows. When the title
 * has none (Claude names its session), the console's machine, which the agent gives. The same
 * split as the PWA, the desktop and iOS. [machine]: `user@host` of the console's machine (agent ≥ 0.24).
 */
fun panelLines(title: String, cwd: String?, machine: String? = null): PanelLines {
    val m = Regex("""^([^\s:]+@[^\s:]+):\s*(.*)$""").find(title.trim())
    val host = m?.groupValues?.get(1)
    val rest = (m?.groupValues?.get(2) ?: title).trim()
    // Without the machine's folder (an older agent, or macOS), a shell's is what follows the host.
    val dir = cwd?.trim()?.takeIf { it.isNotEmpty() } ?: rest.takeIf { host != null && it.isNotEmpty() }
    return PanelLines(host ?: machine, dir, rest.takeIf { it.isNotEmpty() && it != dir })
}

object Consoles {
    const val KIND = "terminal-agent"
    private const val DEFAULT_PROXY = "wss://proxy.dotrino.com"

    class BootError(message: String, val code: String) : Exception(message)

    @Volatile var profile: Profile? = null; private set
    private var identity: PhoneIdentity? = null
    private var conn: ProxyConnection? = null
    private val connLock = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val ui = Handler(Looper.getMainLooper())

    val tabs = ArrayList<Tab>()
    /** Something the screen shows changed (a tab's state, its title, the connection). Always on the main thread. */
    var onChange: () -> Unit = {}
    /** A console of some open tab just finished (or rang the bell): the app plays the trino. */
    @Volatile var onDone: () -> Unit = {}
    /** The connection to the proxy: `online`, `connecting`, `offline`. */
    @Volatile var link = "connecting"; private set

    private fun changed() = ui.post { onChange() }

    /** The phone's profile. Throws [BootError]: `no-identity-app`, `no-profile`, `no-profile-keys`, `no-vault`. */
    /** For the direct road (libwebrtc wants a Context). Set by [boot]. */
    @Volatile private var appContext: Context? = null

    suspend fun boot(context: Context): Profile {
        appContext = context.applicationContext
        profile?.let { return it }
        val id = identity ?: PhoneIdentity(context.applicationContext).also { identity = it }
        val p = try { id.profile() } catch (e: Profile.ProfileError) { throw BootError(e.message ?: e.code, e.code) }
        // Without a vault there is no record that names other machines: nothing to connect to.
        if (p.vault == null) throw BootError("this profile is not linked to a vault", "no-vault")
        profile = p
        return p
    }

    /** DEBUG demo (src/debug/DemoConsolesActivity): a tab fed by a scripted agent, with no profile nor network. */
    @Volatile var demo = false; private set

    fun demoTab(machine: Machine, me: String, ch: Channel): Tab {
        demo = true; link = "online"
        val tab = Tab(machine, me) { ui.post(it) }.apply { onChange = { changed() }; onDone = { Consoles.onDone() } }
        tabs.add(tab); tab.bind(ch, 80, 24, null)
        return tab
    }

    /** The profile changed in the identity app (another account): start over. */
    fun forget() {
        for (t in tabs.toList()) t.drop()
        tabs.clear(); profile = null
        conn?.close(); conn = null
    }

    /** The connection, identified as the profile. One at a time: two callers must not open two. */
    private suspend fun connection(): ProxyConnection = connLock.withLock {
        conn?.let { return it }
        val p = profile ?: throw BootError("no profile", "no-profile")
        link = "connecting"; changed()
        val c = ProxyConnection(p.vault?.proxy ?: DEFAULT_PROXY, "terminal")
        // The most direct road first (CLAUDE.md, 2026-09-03): the console's bytes go by WebRTC
        // (direct, or through TURN) as soon as the channel opens; the proxy is the last resort.
        appContext?.let { c.useDirect(WebRtcDirect(it)) }
        try {
            c.connect()
            c.identifyAs(p.publickey) { p.signData(it) }
        } catch (e: Exception) { c.close(); link = "offline"; changed(); throw e }
        // The profile's TURN (its vault's `transport` drawer): the proxy gives none any more.
        c.enableTurn(p) { what, e -> android.util.Log.w("terminal", "turn: $what", e) }
        conn = c; link = "online"; changed()
        // The topbar's network stats see this connection (dotrino-native ≥ 0.27).
        DotrinoNetwork.register(c.statsSource)
        // When it drops, every session over it is gone: the tabs come back by themselves.
        scope.launch {
            c.awaitClosed()
            DotrinoNetwork.unregister(c.statsSource)
            connLock.withLock { if (conn === c) conn = null }
            link = "offline"; changed()
            for (t in tabs.toList()) t.lost()
            reconnect()
        }
        c
    }

    /** How long the machine has to answer, coming back from the background, before the connection is taken for dead. */
    const val WAKE_MS = 2500L

    /**
     * The app came back to the front. Android may have frozen it and the socket may be dead
     * without anyone knowing yet (it took seconds to find out, with the screen deaf meanwhile).
     * So it is ASKED: every open tab says «checking» at once and pings its machine; if one gets
     * no answer in [WAKE_MS] the connection is dropped here, and the usual way back starts.
     */
    fun wake() {
        if (demo || profile == null) return
        val asked = tabs.filter { it.state == Tab.State.OPEN }
        for (t in asked) t.check()
        scope.launch {
            if (comeBackNow()) return@launch
            delay(WAKE_MS)
            if (asked.any { it.checking }) connLock.withLock { conn }?.close()
        }
    }

    /**
     * The network came back (Android says so): what is lost comes back now, not when the back-off
     * says (up to 30 s with the phone already online).
     */
    fun networkBack() {
        if (demo || profile == null) return
        scope.launch { comeBackNow() }
    }

    /** Without a connection and with lost tabs, try now. True if there was nothing open to check. */
    private suspend fun comeBackNow(): Boolean {
        if (conn != null || tabs.none { it.state == Tab.State.LOST }) return false
        try { connection() } catch (_: Exception) { return true }
        for (t in tabs.toList()) if (t.state == Tab.State.LOST) resume(t)
        return true
    }

    /** While the app is in front, a tab that heard nothing from its machine for this long asks it. */
    const val BEAT_MS = 15_000L
    /** How long it then has to answer before the connection is taken for dead. */
    const val BEAT_ANSWER_MS = 10_000L
    private var beat: Job? = null

    /**
     * The app is in front ([on]) or not. In front, a session that went deaf is noticed without
     * waiting for the app to go to the background and back: a tab that heard nothing from its
     * machine for [BEAT_MS] asks it (`list`), and with no answer in [BEAT_ANSWER_MS] the
     * connection is dropped and the usual way back starts. A tab whose console is talking asks
     * nothing. (The PWA asks the machine on screen every 2 s.)
     */
    fun front(on: Boolean) {
        beat?.cancel(); beat = null
        if (!on || demo) return
        beat = scope.launch {
            while (true) {
                delay(BEAT_MS)
                val since = SystemClock.elapsedRealtime()
                val asked = tabs.toList().filter { it.state == Tab.State.OPEN && since - it.heardAt >= BEAT_MS }
                if (asked.isEmpty()) continue
                ui.post { asked.forEach { it.list() } }
                delay(BEAT_ANSWER_MS)
                if (asked.any { it.state == Tab.State.OPEN && it.heardAt < since }) connLock.withLock { conn }?.close()
            }
        }
    }

    private suspend fun reconnect() {
        var wait = 1_000L
        while (profile != null && tabs.any { it.state != Tab.State.EXITED }) {
            try { connection(); break } catch (_: Exception) { delay(wait); wait = minOf(wait * 2, 30_000) }
        }
        for (t in tabs.toList()) if (t.state == Tab.State.LOST) scope.launch { resume(t) }
    }

    /** The machines of the account that are ON and run the terminal agent. */
    suspend fun machines(): List<Machine> {
        val p = profile ?: throw BootError("no profile", "no-profile")
        val candidates = RemoteAgent.candidates(p)
        val found = RemoteAgent.probe(connection(), candidates.map { it.first })
        return candidates.filter { found[it.first] == KIND }
            .map { (pub, label) -> Machine(pub, label?.takeIf { it.isNotBlank() } ?: Delegation.keyLabel(pub)) }
            .sortedBy { it.label.lowercase() }
    }

    /**
     * The tab of [machine]: one per machine, as in the PWA. If it is already open, that one; if not, a
     * new one that attaches to a free console of the machine (or opens one when none is free).
     */
    suspend fun enter(machine: Machine, cols: Int, rows: Int): Tab {
        tabs.firstOrNull { it.machine == machine }?.let { return it }
        val p = profile ?: throw BootError("no profile", "no-profile")
        val session = openSession(p, machine)
        val tab = Tab(machine, p.publickey) { ui.post(it) }.apply { onChange = { changed() }; onDone = { Consoles.onDone() } }
        ui.post { tabs.add(tab); tab.bind(session.channel(), cols, rows, null); changed() }
        return tab
    }

    /**
     * A session with [machine]. If its paper names a record newer than the phone's (the vault
     * changed it), the phone catches up from the vault once and keeps the new record for every
     * app; until then this failed with `acta-vieja`.
     */
    private suspend fun openSession(p: Profile, machine: Machine): RemoteAgent.Session {
        val c = connection()
        return RemoteAgent.open(p, c, machine.pubkey, catchUp = {
            val id = identity ?: throw BootError("no identity", "no-identity-app")
            id.catchUp(p, c).also { profile = it }
        })
    }

    /** Over a new session, the tab comes back to the console it had (the screen is replayed). */
    private suspend fun resume(tab: Tab) {
        // Two ways back can meet (the back-off, the network coming back, «Retry»): one goes.
        if (!tab.resumeLock.tryLock()) return
        try {
            if (tab !in tabs || (tab.state != Tab.State.LOST && tab.state != Tab.State.FAILED)) return
            val p = profile ?: return
            val s = openSession(p, tab.machine)
            ui.post { tab.bind(s.channel(), tab.screenCols, tab.screenRows, tab.consoleId); changed() }
        } catch (e: Exception) {
            ui.post { tab.failedWith(e) }
        } finally { tab.resumeLock.unlock() }
    }

    /**
     * The code of each machine that asks for one, by the machine's key. In MEMORY only: it lasts
     * while the app lives, so coming back after a dropped connection does not ask again.
     */
    internal val codes = java.util.concurrent.ConcurrentHashMap<String, String>()

    /**
     * A machine on screen: its session, the console it shows ([consoleId]) and the machine's
     * consoles ([consoles], for the panel). The same rules as the PWA (`src/main.js`):
     *  · switching to another console goes over the same session (`attach` / `open`);
     *  · the emulator has the CONSOLE's size, not the screen's: whoever has the size decides it
     *    (⤢, or the last one that attached), and this screen shows it at that size;
     *  · the screen's size is said with `resize`, and the agent applies it only if it is ours.
     * [post] runs on the main thread (the tests run it right away).
     */
    class Tab(val machine: Machine, private val myDevice: String?, private val post: (() -> Unit) -> Unit) {
        /** LOCKED: the machine asks for its code (`dotrino-terminal lock`) and it has not been typed on this session. */
        enum class State { CONNECTING, OPEN, LOCKED, LOST, EXITED, FAILED }

        val terminal = Terminal(80, 24)
        var state = State.CONNECTING; private set
        /** The console on screen. */
        var consoleId: String? = null; private set
        /** The machine's consoles, in the panel's order: the machine's (by number until someone moves one). */
        var consoles: List<ConsoleInfo> = emptyList(); private set
        /** Why it failed, or the exit code as text. */
        var note: String? = null; private set
        /** The columns and rows that fit on this screen (not the console's). */
        var screenCols = 80; private set
        var screenRows = 24; private set
        /** The size last SAID to the agent. While a console is being attached the screen's size is
         *  only kept ([screen]); if it changed meanwhile (the keyboard came up), it is said on `attached`. */
        private var saidCols = 0
        private var saidRows = 0
        /** Redraw the emulator (main thread). */
        var onOutput: () -> Unit = {}
        var onBell: () -> Unit = {}
        /** Something the panel or the tab strip shows changed. */
        var onChange: () -> Unit = {}
        /** One of the machine's consoles just finished its task (or rang the bell). */
        var onDone: () -> Unit = {}
        /** Coming back, its console was gone on the machine (it restarted): a new one was opened instead. */
        var onGone: () -> Unit = {}

        /**
         * An image sent to the machine ended: [path] is where the machine kept it (what is typed
         * into the console), or [problem] says why not (`timeout`: the machine's terminal is older
         * than 0.43 and does not answer; `not-image`, `too-big`; `lost`: the connection dropped).
         */
        var onImage: (path: String?, problem: String?) -> Unit = { _, _ -> }
        /** An image is on its way to the machine. */
        val sendingImage: Boolean get() = upload != null
        /** Moves with every piece the machine acknowledges: whoever watches for a stall compares it. */
        var imageProgress = 0; private set
        private class Upload(val up: String, val bytes: ByteArray) { var at = 0; var seq = 0; var end = 0 }
        private var upload: Upload? = null

        /**
         * A file of the machine asked with [fetchFile] ended: [file] is it, or [problem] says why
         * not (one of [FETCH_FAILS]; `timeout`: the machine's terminal is older than 0.50 and does
         * not answer; `lost`: the connection dropped).
         */
        var onFetch: (file: Fetched?, problem: String?) -> Unit = { _, _ -> }
        /** [got] of [total] bytes have arrived. */
        var onFetchProgress: (got: Long, total: Long) -> Unit = { _, _ -> }
        /** A file is on its way from the machine. */
        val fetching: Boolean get() = fetch != null
        /** Moves with every piece that arrives: whoever watches for a stall compares it. */
        var fetchProgress = 0; private set
        private class Fetch(val id: String, val path: String) {
            var seq = 0; var size = -1L; var mtime = 0.0; var name = ""; var where = ""
            val bytes = java.io.ByteArrayOutputStream()
        }
        private var fetch: Fetch? = null

        private var channel: Channel? = null
        private var off: (() -> Unit)? = null
        private var offError: (() -> Unit)? = null
        private var fresh = true                                      // the next replay starts a clean screen
        private var wantId: String? = null                            // the console asked for (null: a new one)
        private var leftId: String? = null                            // the console just left, until the agent answers
        private var choosing = false                                  // waiting for the list to pick a free console
        private var resuming = false                                  // coming back to the console it had, over a new session
        private var trying: String? = null                            // the code sent, waiting for the agent's answer
        private var triedKept = false                                 // the remembered code was already sent on this lock
        /** Back from the background: the machine was asked and has not answered yet ([Consoles.wake]). */
        var checking = false; private set
        /** When something last came from the machine ([SystemClock.elapsedRealtime]). */
        @Volatile internal var heardAt = 0L; private set
        internal val resumeLock = Mutex()
        /** Failed tries in a row to come back, for the back-off; an `attached` clears it. */
        private var attempts = 0
        private var retryJob: Job? = null
        /** While LOCKED: why the last code was not taken (`bad-code`, `wait`), or null if none was tried. */
        var codeProblem: String? = null; private set
        /** With `wait`: how long the machine makes everyone wait, in ms. */
        var codeWaitMs = 0L; private set

        init {
            // What the emulator answers by itself (a cursor report) goes back as typed input.
            terminal.onReply = { input(it) }
            terminal.onBell = { onBell() }
        }

        /**
         * How many OTHERS watch a console: windows of the machine and other devices. This phone
         * does not count, on screen or not: after the app slept, its old session stays attached on
         * the machine for a while, and that made its own consoles look «open on another device».
         */
        fun othersWatching(c: ConsoleInfo): Int = c.watcherDevices.count { !Delegation.samePubkey(it, myDevice) }

        /**
         * The console to show when none was asked for (entering the machine, or closing the one on
         * screen, [except]): one nobody else is watching; if all are watched, the first anyway. A
         * NEW one only when the machine has none left (owner, 2026-10-07).
         */
        private fun pick(except: String?): ConsoleInfo? {
            val rest = consoles.filter { it.id != except }
            return rest.firstOrNull { othersWatching(it) == 0 } ?: rest.firstOrNull()
        }

        /** The console on screen, as the agent last described it. */
        val current: ConsoleInfo? get() = consoles.firstOrNull { it.id == consoleId }
        /** Its number (fixed while it lives), or null. */
        val number: Int? get() = current?.n?.takeIf { it > 0 }
        val label: String get() = machine.label

        fun bind(ch: Channel, cols: Int, rows: Int, resume: String?) {
            release()
            channel = ch; fresh = true; state = State.CONNECTING; note = null
            heardAt = SystemClock.elapsedRealtime()
            screenCols = cols; screenRows = rows
            off = ch.onMessage { m -> post { handle(m) } }
            offError = ch.onError { e -> post { if (state == State.OPEN || state == State.CONNECTING) failedWith(e) } }
            resuming = resume != null
            // Coming back over a new session is not opening the console: it keeps the size it has.
            if (resume != null) send("attach", resume, keep = true)
            else { choosing = true; list() }                          // a free console if there is one
        }

        private fun send(type: String, id: String?, keep: Boolean = false) {
            fresh = true
            leftId = consoleId.takeIf { it != id }; wantId = id
            saidCols = screenCols; saidRows = screenRows
            channel?.send(buildJsonObject {
                put("type", type); if (id != null) put("id", id)
                put("cols", screenCols); put("rows", screenRows)
                if (keep) put("keep", true)
            })
        }

        private fun sayScreen() {
            saidCols = screenCols; saidRows = screenRows
            try { channel?.send(buildJsonObject { put("type", "resize"); put("cols", screenCols); put("rows", screenRows) }) } catch (_: Exception) {}
        }

        /** Ask the agent for the machine's consoles (the panel). */
        fun list() { try { channel?.send(buildJsonObject { put("type", "list") }) } catch (_: Exception) {} }

        /** Ask the machine anything, to know the connection is alive. Any answer clears [checking]. */
        internal fun check() { if (state != State.OPEN) return; checking = true; onChange(); list() }

        internal fun handle(m: JsonObject) {
            heardAt = SystemClock.elapsedRealtime()
            if (checking) { checking = false; onChange() }
            when ((m["type"] as? JsonPrimitive)?.content) {
                "consoles" -> {
                    listed((m["list"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.let(::consoleOf) })
                    if (choosing) {
                        choosing = false
                        val pick = pick(null)
                        if (pick != null) send("attach", pick.id) else send("open", null)
                    }
                    current?.let(::follow)
                    onChange()
                }
                // The screen as the agent keeps it, in pieces: a clean emulator first, then the pieces.
                "replay" -> { if (!wanted(m)) return; if (fresh) { terminal.feed("\u001bc"); fresh = false }; feed(m) }
                "out" -> { if (wanted(m)) feed(m) }
                "attached" -> {
                    consoleId = (m["id"] as? JsonPrimitive)?.content
                    wantId = consoleId; leftId = null
                    (m["console"] as? JsonObject)?.let(::consoleOf)?.let { upsert(it); follow(it) }
                    state = State.OPEN; note = null; resuming = false; attempts = 0
                    // The size went in the `attach`; it may have changed while attaching. The agent
                    // follows it only if this screen is the one that set the size.
                    sayScreen()
                    if (pendingInput.isNotEmpty()) { val t = pendingInput.toString(); pendingInput.clear(); input(t) }
                    list(); onChange()
                }
                // The note (or the task) was changed: the console as the machine has it now.
                "noted" -> { (m["console"] as? JsonObject)?.let(::consoleOf)?.let(::upsert); onChange() }
                // A piece of the image arrived on the machine; the last one says where it was kept.
                "filed" -> {
                    val u = upload ?: return
                    if ((m["up"] as? JsonPrimitive)?.content != u.up || (m["seq"] as? JsonPrimitive)?.intOrNull != u.seq) return
                    imageProgress++
                    if (u.end >= u.bytes.size) {
                        upload = null
                        val path = (m["path"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                        if (path.isNullOrEmpty()) onImage(null, "bad-file") else onImage(path, null)
                    } else { u.at = u.end; u.seq++; sendPiece(u) }
                }
                // A piece of the file asked with fetchFile; the last one says so.
                "fetched" -> {
                    val f = fetch ?: return
                    if ((m["id"] as? JsonPrimitive)?.content != f.id) return
                    gotPiece(f, m)
                }
                "meta" -> {
                    val info = (m["console"] as? JsonObject)?.let(::consoleOf) ?: return
                    upsert(info)
                    if (info.id == consoleId) follow(info)
                    onChange()
                }
                "exit" -> { state = State.EXITED; pendingInput.clear(); note = (m["code"] as? JsonPrimitive)?.content; list(); onChange() }
                // The machine's code was right: it is remembered while the app lives, and the tab goes on.
                "unlocked" -> {
                    trying?.let { codes[machine.pubkey] = it }
                    trying = null; triedKept = false; codeProblem = null; codeWaitMs = 0
                    state = State.CONNECTING
                    if (consoleId != null) { resuming = true; send("attach", consoleId, keep = true) } else { choosing = true; list() }
                    onChange()
                }
                "fail" -> {
                    val code = (m["code"] as? JsonPrimitive)?.content
                    // The machine asks for its code. The one typed before (if any) is tried once by
                    // itself; if there is none or it no longer works, the screen asks.
                    if (code == "locked") {
                        if (state != State.LOCKED) { state = State.LOCKED; codeProblem = null }
                        val kept = codes[machine.pubkey]
                        if (kept != null && !triedKept && trying == null) { triedKept = true; unlock(kept) }
                        onChange(); return
                    }
                    if (code == "bad-code" || code == "wait") {
                        codes.remove(machine.pubkey); trying = null
                        state = State.LOCKED; codeProblem = code
                        codeWaitMs = (m["retryMs"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.toLong() ?: 0
                        onChange(); return
                    }
                    // The machine did not take the image: the console goes on as it was.
                    if (upload != null && code in IMAGE_FAILS) { upload = null; onImage(null, code); return }
                    // The machine did not send the file: the console goes on as it was.
                    if (fetch != null && code in FETCH_FAILS) { endFetch(null, code); return }
                    // Coming back after the machine restarted: its consoles died with it. A new one, and it is said (as the PWA).
                    if (code == "no-console" && resuming) { resuming = false; consoleId = null; send("open", null); onGone(); return }
                    // The console is gone on the machine (it was closed there, or the agent restarted).
                    if (code == "no-console") { state = State.EXITED; note = code } else { state = State.FAILED; note = (m["message"] as? JsonPrimitive)?.content ?: code }
                    list(); onChange()
                }
            }
        }

        private fun upsert(info: ConsoleInfo) {
            // In its place (the order is the machine's); one not seen yet goes last until the next list.
            listed(if (consoles.any { it.id == info.id }) consoles.map { if (it.id == info.id) info else it } else consoles + info)
        }

        /** The machine's consoles as it now tells them. One that just finished is said ([onDone]). */
        private fun listed(now: List<ConsoleInfo>) {
            val rings = justDone(consoles, now)
            consoles = now
            if (rings) onDone()
        }

        /** The emulator takes the console's size: if another screen has it, this one shows it at that size. */
        private fun follow(info: ConsoleInfo) {
            if (info.cols <= 0 || info.rows <= 0) return
            if (info.cols != terminal.cols || info.rows != terminal.rows) { terminal.resize(info.cols, info.rows); onOutput() }
        }

        /**
         * Is what arrived of the console on screen (or the one asked for)? What the console just
         * left still sends arrives late at times (its history comes in pieces) and, painted, it
         * covered the new one's screen (2026-10-14). An older agent puts no `id`: that passes.
         */
        private fun wanted(m: JsonObject): Boolean {
            val id = (m["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return true
            return if (wantId != null) id == wantId else id != leftId
        }

        private fun feed(m: JsonObject) {
            val data = (m["data"] as? JsonPrimitive)?.content ?: return
            terminal.feed(data); onOutput()
        }

        /** Type the machine's code. The agent answers `unlocked`, or says why not ([codeProblem]). */
        fun unlock(code: String) {
            trying = code
            try { channel?.send(buildJsonObject { put("type", "unlock"); put("code", code) }) } catch (_: Exception) { trying = null }
        }

        /**
         * Sends an image to the machine, which keeps it and answers WHERE ([onImage]): that path is
         * what goes into the console. In pieces, each one waiting for its acknowledgement (agent ≥ 0.43).
         * False if it could not even start: no console on screen, or another image is on its way.
         */
        fun sendImage(bytes: ByteArray): Boolean {
            if (state != State.OPEN || consoleId == null || upload != null || fetch != null || bytes.isEmpty()) return false
            val u = Upload(java.util.UUID.randomUUID().toString().replace("-", "").take(16), bytes)
            upload = u
            sendPiece(u)
            return true
        }

        private fun sendPiece(u: Upload) {
            u.end = minOf(u.bytes.size, u.at + FILE_CHUNK)
            val data = java.util.Base64.getEncoder().encodeToString(u.bytes.copyOfRange(u.at, u.end))
            try {
                channel?.send(buildJsonObject {
                    put("type", "file"); put("up", u.up); put("seq", u.seq); put("data", data)
                    if (u.end >= u.bytes.size) put("last", true)
                }) ?: throw IllegalStateException("no channel")
            } catch (e: Exception) { upload = null; onImage(null, sendProblem(e)) }
        }

        /** The machine has not acknowledged a piece in a long while: an older terminal never answers. */
        fun imageStalled() { if (upload != null) { upload = null; onImage(null, "timeout") } }

        /**
         * Brings a file of the machine (a path that showed in the console) and says it on
         * [onFetch]. A relative path hangs from the folder of the console on screen (the agent
         * resolves it). In pieces, one asked after the other (agent ≥ 0.50; an older one never
         * answers: [fetchStalled]). If its size or date change on the way, it stops with `changed`.
         * False if it could not even start: no console on screen, or something else is on its way.
         */
        fun fetchFile(path: String): Boolean {
            if (state != State.OPEN || consoleId == null || upload != null || fetch != null || path.isEmpty()) return false
            val f = Fetch(java.util.UUID.randomUUID().toString().replace("-", "").take(16), path)
            fetch = f
            askPiece(f)
            return true
        }

        private fun askPiece(f: Fetch) {
            try {
                channel?.send(buildJsonObject { put("type", "fetch"); put("id", f.id); put("path", f.path); put("seq", f.seq) })
                    ?: throw IllegalStateException("no channel")
            } catch (e: Exception) { endFetch(null, sendProblem(e)) }
        }

        private fun gotPiece(f: Fetch, m: JsonObject) {
            fun str(k: String) = (m[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val seq = (m["seq"] as? JsonPrimitive)?.intOrNull
            val size = (m["size"] as? JsonPrimitive)?.longOrNull
            val mtime = (m["mtime"] as? JsonPrimitive)?.doubleOrNull
            val name = str("name"); val where = str("path"); val data = str("data")
            if (seq != f.seq || size == null || size < 0 || size > FETCH_MAX || mtime == null || name.isNullOrEmpty() || where.isNullOrEmpty() || data == null) {
                android.util.Log.w("terminal", "fetch: the machine answered a piece that does not fit (seq $seq, want ${f.seq})")
                endFetch(null, "bad-fetch"); return
            }
            if (f.size < 0) { f.size = size; f.mtime = mtime; f.name = name; f.where = where }
            else if (size != f.size || mtime != f.mtime) { endFetch(null, "changed"); return }
            val part = try { java.util.Base64.getDecoder().decode(data) } catch (_: IllegalArgumentException) { endFetch(null, "bad-fetch"); return }
            f.bytes.write(part)
            fetchProgress++
            if (f.bytes.size() > f.size) { endFetch(null, "bad-fetch"); return }
            onFetchProgress(f.bytes.size().toLong(), f.size)
            val last = (m["last"] as? JsonPrimitive)?.booleanOrNull == true
            if (last) {
                if (f.bytes.size().toLong() != f.size) { endFetch(null, "changed"); return }
                endFetch(Fetched(f.name, f.where, f.bytes.toByteArray()), null)
            } else if (part.isEmpty()) endFetch(null, "bad-fetch")
            else { f.seq++; askPiece(f) }
        }

        private fun endFetch(file: Fetched?, problem: String?) { fetch = null; onFetch(file, problem) }

        /** No piece arrived in a long while: an older terminal never answers. */
        fun fetchStalled() { if (fetch != null) endFetch(null, "timeout") }

        /** What was typed while the console was still being attached (a switch, a reconnection): it
         *  goes the moment it is (owner, 2026-10-07: Enter right after changing console sent nothing). */
        private val pendingInput = StringBuilder()

        fun input(text: String) {
            if (state == State.CONNECTING) { pendingInput.append(text); return }
            if (state != State.OPEN) return
            try { channel?.send(buildJsonObject { put("type", "input"); put("data", text) }) } catch (_: Exception) { /* the connection dropped: `lost` brings it back */ }
        }

        /** What fits on this screen changed (rotating, the keyboard, the font). The agent applies it only if the size is ours. */
        fun screen(cols: Int, rows: Int) {
            if (cols == screenCols && rows == screenRows) return
            screenCols = cols; screenRows = rows
            if (state != State.OPEN) return
            sayScreen()
        }

        /** Another console of the machine (or a new one, with null) on this screen, over the same session. */
        fun switchTo(id: String?) {
            if (id != null && id == consoleId && state == State.OPEN) return
            state = State.CONNECTING; note = null
            send(if (id != null) "attach" else "open", id)
            onChange()
        }

        /** Is this screen the one that set the console's size? */
        fun sizeIsMine(c: ConsoleInfo?): Boolean = c?.sizeBy?.let { Delegation.samePubkey(it.device, myDevice) } == true

        /** ⤢: the console on screen takes this screen's size NOW. Nothing stays chosen. */
        fun useMySize() {
            if (state != State.OPEN) return
            try {
                channel?.send(buildJsonObject { put("type", "resize"); put("cols", screenCols); put("rows", screenRows) })
                channel?.send(buildJsonObject { put("type", "take") })
            } catch (_: Exception) {}
        }

        /** Close a console on the machine. If it is the one on screen, first move to another free one (or a new one). */
        fun killConsole(id: String) {
            if (id == consoleId) switchTo(pick(id)?.id)
            try { channel?.send(buildJsonObject { put("type", "kill"); put("id", id) }) } catch (_: Exception) {}
            list()
        }

        /** The person's note of the console on screen. Shown at once; the machine's answer confirms it. */
        fun setNote(text: String) {
            val c = current ?: return
            upsert(c.copy(note = text))
            try { channel?.send(buildJsonObject { put("type", "note"); put("id", c.id); put("text", text) }) } catch (_: Exception) {}
            onChange()
        }

        /** Removes the task the program set on the console on screen (it is not edited here, only removed). */
        fun clearTask() {
            val c = current ?: return
            upsert(c.copy(task = ""))
            try { channel?.send(buildJsonObject { put("type", "note"); put("id", c.id); put("task", "") }) } catch (_: Exception) {}
            onChange()
        }

        /**
         * The panel's order, by dragging: [id] takes the place of [over]. The order is the machine's
         * (agent ≥ 0.26), so every screen sees it; it is shown here at once and the machine's answer
         * (the list, in order) confirms it.
         */
        fun move(id: String, over: String) {
            val to = dropTarget(consoles.map { it.id }, id, over) ?: return
            val moved = consoles.first { it.id == id }
            val rest = consoles.filter { it.id != id }
            val at = to.before?.let { b -> rest.indexOfFirst { it.id == b } } ?: rest.size
            consoles = rest.take(at) + moved + rest.drop(at)
            try { channel?.send(buildJsonObject { put("type", "move"); put("id", id); to.before?.let { put("before", it) } }) } catch (_: Exception) {}
            onChange()
        }

        /** The tab's ×: closes the console on screen on the machine too (as the PWA's × does), and the tab. */
        /** The tab's ×: LEAVES the console (it stays alive on the machine; owner, 2026-10-07: closing the
         *  tab must never close the console) and drops the tab. A console is closed from the panel. */
        fun leave() {
            if (state == State.OPEN) try { channel?.send(buildJsonObject { put("type", "detach") }) } catch (_: Exception) {}
            drop()
        }

        /** Leave the tab without touching the console: it stays alive on the machine. */
        internal fun drop() { retryJob?.cancel(); release(); tabs.remove(this); changed() }

        internal fun release() {
            off?.invoke(); offError?.invoke(); off = null; offError = null; channel?.close(); channel = null
            if (upload != null) { upload = null; onImage(null, "lost") }
            if (fetch != null) endFetch(null, "lost")
        }

        /** The connection dropped under this tab: it comes back by itself. */
        internal fun lost() { checking = false; if (state == State.OPEN || state == State.CONNECTING) { release(); state = State.LOST; onChange() } }

        /**
         * Coming back failed (or the session broke): try again, but not at once. Without network
         * the try fails in an instant, and trying again at once was a loop with no pause that
         * opened a connection per turn and flooded the screen until the app was restarted.
         */
        internal fun lostWith(why: String?) {
            release(); state = State.LOST; note = why; onChange()
            val wait = minOf(1_000L shl minOf(attempts, 5), 30_000L)
            attempts++
            retryJob?.cancel()
            retryJob = scope.launch { delay(wait); resume(this@Tab) }
        }

        /**
         * The session broke, or coming back failed. If the machine turned this phone away and only
         * the vault can change that, it is said and nothing is tried until the user asks ([retry]).
         */
        internal fun failedWith(e: Throwable) {
            val why = refusalOf(e)
            if (why !in FINAL_REFUSALS) return lostWith(e.message)
            retryJob?.cancel(); release(); state = State.FAILED; note = why; onChange()
        }

        /** Try again by hand, from the tab's note: now. */
        fun retry() { retryJob?.cancel(); attempts = 0; scope.launch { resume(this@Tab) } }
    }
}
