package com.dotrino.terminal

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The tab of a machine against a scripted agent: the same rules as the PWA's panel (pick a free
 * console, switch over the same session, the emulator follows the CONSOLE's size, ⤢, closing the
 * console on screen first moves to another one).
 */
class TabTest {
    private val me = """{"kty":"EC","crv":"P-256","x":"AAA","y":"BBB"}"""
    private val other = """{"kty":"EC","crv":"P-256","x":"CCC","y":"DDD"}"""

    /** A channel that keeps what the tab sends and lets the test answer as the agent. */
    private class FakeChannel : Channel {
        val sent = ArrayList<JsonObject>()
        private val listeners = ArrayList<(JsonObject) -> Unit>()
        override fun send(payload: JsonObject) { sent.add(payload) }
        override fun onMessage(l: (JsonObject) -> Unit): () -> Unit { listeners.add(l); return { listeners.remove(l) } }
        override fun onError(l: (Exception) -> Unit): () -> Unit = {}
        override fun close() {}
        fun agent(m: JsonObject) { for (l in listeners.toList()) l(m) }
        fun last(type: String) = sent.lastOrNull { (it["type"] as JsonPrimitive).content == type }
        fun types() = sent.map { (it["type"] as JsonPrimitive).content }
    }

    private fun console(id: String, n: Int, cols: Int, rows: Int, watchers: Int = 0, by: String? = null, title: String = "", watcher: String? = null) = buildJsonObject {
        put("id", id); put("n", n); put("title", title); put("cols", cols); put("rows", rows); put("viewers", watchers)
        putJsonArray("watchers") { repeat(watchers) { add(buildJsonObject { put("origin", "remote"); if (watcher != null) put("device", watcher) }) } }
        if (by != null) putJsonObject("sizeBy") { put("origin", "remote"); put("device", by) }
    }

    private fun consoles(vararg list: JsonObject) = buildJsonObject { put("type", "consoles"); put("list", buildJsonArray { list.forEach { add(it) } }) }
    private fun attached(c: JsonObject) = buildJsonObject { put("type", "attached"); put("id", c["id"]!!); put("console", c) }

    private fun tab(): Pair<Consoles.Tab, FakeChannel> {
        val t = Consoles.Tab(Machine(other, "PC"), me) { it() }
        val ch = FakeChannel()
        t.bind(ch, 50, 20, null)
        return t to ch
    }

    @Test fun picksAFreeConsoleAndOpensOneOnlyWhenThereIsNone() {
        val (_, ch) = tab()
        assertEquals("first it asks for the list", listOf("list"), ch.types())
        ch.agent(consoles(console("a", 1, 80, 24, watchers = 1), console("b", 2, 80, 24)))
        assertEquals("the free one", "b", (ch.last("attach")!!["id"] as JsonPrimitive).content)
        assertEquals("with this screen's size", 50, (ch.last("attach")!!["cols"] as JsonPrimitive).content.toInt())

        val (_, ch2) = tab()
        ch2.agent(consoles(console("a", 1, 80, 24, watchers = 1)))
        assertEquals("none free, but one exists: that one, not a new one", "a", (ch2.last("attach")!!["id"] as JsonPrimitive).content)
        assertFalse(ch2.types().contains("open"))

        val (_, ch3) = tab()
        ch3.agent(consoles())
        assertTrue("the machine has none: a new one", ch3.types().contains("open"))
    }

    @Test fun aConsolePutOnScreenSaysItsSizeAndNothingIsChosen() {
        val (t, ch) = tab()
        ch.agent(consoles(console("a", 1, 80, 24), console("b", 2, 80, 24)))
        assertNull("opening or switching takes the size: no `keep`", ch.last("attach")!!["keep"])
        ch.agent(attached(console("a", 1, 50, 20, watchers = 1, by = me)))
        assertFalse("nothing is chosen on purpose", ch.types().contains("take"))
        t.switchTo("b")
        assertNull(ch.last("attach")!!["keep"])
        ch.sent.clear()
        t.screen(50, 11)                                   // the keyboard came up before the agent answered
        assertNull("nothing is said while attaching", ch.last("resize"))
        ch.agent(attached(console("b", 2, 50, 20, watchers = 1, by = me)))
        assertEquals("the size it has NOW", 11, (ch.last("resize")!!["rows"] as JsonPrimitive).content.toInt())
    }

    @Test fun theEmulatorFollowsTheConsoleSizeNotTheScreen() {
        val (t, ch) = tab()
        ch.agent(consoles())
        val c = console("a", 1, 120, 40, watchers = 2, by = other)
        ch.agent(attached(c))
        assertEquals(Consoles.Tab.State.OPEN, t.state)
        assertEquals("another screen has the size: shown at it", 120, t.terminal.cols)
        assertEquals(40, t.terminal.rows)
        ch.agent(buildJsonObject { put("type", "meta"); put("console", console("a", 1, 90, 30, watchers = 2, by = other)) })
        assertEquals("and it follows it when it changes", 90, t.terminal.cols)
        // This screen's size goes as `resize`; the agent decides.
        t.screen(60, 22)
        assertEquals(60, (ch.last("resize")!!["cols"] as JsonPrimitive).content.toInt())
        assertEquals("the emulator does not take it by itself", 90, t.terminal.cols)
    }

    @Test fun switchingGoesOverTheSameSessionAndCleansTheScreen() {
        val (t, ch) = tab()
        ch.agent(consoles(console("a", 1, 50, 20), console("b", 2, 50, 20)))
        ch.agent(attached(console("a", 1, 50, 20, watchers = 1, by = me)))
        ch.agent(buildJsonObject { put("type", "replay"); put("data", "AAA") })
        t.switchTo("b")
        assertEquals("b", (ch.last("attach")!!["id"] as JsonPrimitive).content)
        ch.agent(attached(console("b", 2, 50, 20, watchers = 1, by = me)))
        ch.agent(buildJsonObject { put("type", "replay"); put("data", "BBB") })
        assertEquals("b", t.consoleId)
        assertEquals(2, t.number)
        assertTrue("the screen of b only", t.terminal.text(0).startsWith("BBB"))
    }

    @Test fun whatTheConsoleJustLeftStillSendsIsNotPainted() {
        val (t, ch) = tab()
        ch.agent(consoles(console("a", 1, 50, 20), console("b", 2, 50, 20)))
        ch.agent(attached(console("a", 1, 50, 20, watchers = 1, by = me)))
        ch.agent(buildJsonObject { put("type", "replay"); put("id", "a"); put("data", "AAA") })
        t.switchTo("b")
        // Its history arrives late, in pieces, and starts with a reset: it must not touch the screen.
        ch.agent(buildJsonObject { put("type", "replay"); put("id", "a"); put("data", "\u001bcLATE-A") })
        ch.agent(attached(console("b", 2, 50, 20, watchers = 1, by = me)))
        ch.agent(buildJsonObject { put("type", "replay"); put("id", "b"); put("data", "BBB") })
        ch.agent(buildJsonObject { put("type", "out"); put("id", "a"); put("data", "MORE-A") })
        ch.agent(buildJsonObject { put("type", "out"); put("id", "b"); put("data", "-b") })
        // An older agent puts no id: that passes.
        ch.agent(buildJsonObject { put("type", "out"); put("data", "!") })
        assertEquals("BBB-b!", t.terminal.text(0).trim())
        // Opening a NEW one: nothing more of the one left, whatever the new one's id turns out to be.
        t.switchTo(null)
        ch.agent(buildJsonObject { put("type", "out"); put("id", "b"); put("data", "LATE-B") })
        ch.agent(buildJsonObject { put("type", "replay"); put("id", "c"); put("data", "CCC") })
        assertEquals("CCC", t.terminal.text(0).trim())
    }

    @Test fun theSizeButtonTakesTheSizeNow() {
        val (t, ch) = tab()
        ch.agent(consoles())
        ch.agent(attached(console("a", 1, 50, 20, watchers = 2, by = other)))
        assertFalse(t.sizeIsMine(t.current))
        t.useMySize()
        assertEquals("the size first, then take it", listOf("resize", "take"), ch.types().takeLast(2))
        ch.agent(buildJsonObject { put("type", "meta"); put("console", console("a", 1, 50, 20, watchers = 2, by = me)) })
        assertTrue(t.sizeIsMine(t.current))
    }

    @Test fun closingTheConsoleOnScreenFirstMovesToAnother() {
        val (t, ch) = tab()
        ch.agent(consoles(console("a", 1, 50, 20), console("b", 2, 50, 20)))
        ch.agent(attached(console("a", 1, 50, 20, watchers = 1, by = me)))
        t.killConsole("a")
        val tail = ch.types().takeLast(3)
        assertEquals(listOf("attach", "kill", "list"), tail)
        assertEquals("b", (ch.last("attach")!!["id"] as JsonPrimitive).content)
        assertEquals("a", (ch.last("kill")!!["id"] as JsonPrimitive).content)
    }

    @Test fun titlesAreCutOnTheLeftKeepingTheLastFolder() {
        assertEquals("~", shortTitle("seyacat@loca: ~"))
        assertEquals("…/desktop/vendor", shortTitle("seyacat@loca: /mnt/sda1/Dotrino/dotrino-terminal/desktop/vendor"))
        assertEquals("/mnt/sda1/Dotrino", shortTitle("seyacat@loca: /mnt/sda1/Dotrino"))
        assertEquals("vim main.rs", shortTitle("vim main.rs"))
        assertNull(consoleOf(buildJsonObject { put("n", 1) }))
    }

    @Test fun activityIsWhatTheAgentSays() {
        val base = console("a", 1, 50, 20)
        assertEquals(ConsoleInfo.Activity.IDLE, consoleOf(base)!!.activity)
        assertEquals(ConsoleInfo.Activity.BUSY, consoleOf(JsonObject(base + ("activity" to JsonPrimitive("busy"))))!!.activity)
        assertEquals(ConsoleInfo.Activity.DONE, consoleOf(JsonObject(base + ("activity" to JsonPrimitive("idle")) + ("doneAt" to JsonPrimitive(1759700000000))))!!.activity)
        // An agent older than 0.17 says nothing: idle, not an error.
        assertNull(consoleOf(base)!!.doneAt)
    }

    @Test fun comingBackToAConsoleThatIsGoneOpensANewOneAndSaysIt() {
        val t = Consoles.Tab(Machine(other, "PC"), me) { it() }
        val ch = FakeChannel()
        var gone = 0
        t.onGone = { gone++ }
        t.bind(ch, 50, 20, "old")                                     // over a new session, back to the console it had
        assertEquals("old", (ch.last("attach")!!["id"] as JsonPrimitive).content)
        ch.agent(buildJsonObject { put("type", "fail"); put("code", "no-console"); put("message", "no such console") })
        assertEquals("open", ch.types().last())
        assertEquals(1, gone)
        ch.agent(attached(console("new", 1, 50, 20, watchers = 1, by = me)))
        assertEquals(Consoles.Tab.State.OPEN, t.state); assertEquals("new", t.consoleId)
        // Picking, by hand, a console that is gone is still said as gone: nothing is opened behind the user's back.
        t.switchTo("stale")
        ch.agent(buildJsonObject { put("type", "fail"); put("code", "no-console") })
        assertEquals(Consoles.Tab.State.EXITED, t.state); assertEquals(1, gone)
    }

    private fun fail(code: String, retryMs: Long? = null) = buildJsonObject { put("type", "fail"); put("code", code); if (retryMs != null) put("retryMs", retryMs) }

    @Test fun aMachineWithACodeAsksForItAndGoesOnOnceTyped() {
        Consoles.codes.clear()
        val (tab, ch) = tab()
        ch.agent(fail("locked"))                                    // the first `list` was refused
        assertEquals(Consoles.Tab.State.LOCKED, tab.state)
        assertNull(ch.last("unlock"))                               // nothing remembered: the screen asks
        tab.unlock("0000")
        ch.agent(fail("bad-code"))
        assertEquals(Consoles.Tab.State.LOCKED, tab.state); assertEquals("bad-code", tab.codeProblem)
        tab.unlock("4821")
        ch.agent(buildJsonObject { put("type", "unlocked") })
        assertEquals(Consoles.Tab.State.CONNECTING, tab.state)
        assertEquals("list", ch.types().last())                     // it goes on where it was: picking a console
        assertEquals("4821", Consoles.codes[tab.machine.pubkey])
    }

    @Test fun theRememberedCodeIsTriedOnceByItselfAndForgottenIfWrong() {
        Consoles.codes.clear()
        val (tab, ch) = tab()
        Consoles.codes[tab.machine.pubkey] = "4821"
        ch.agent(fail("locked"))
        assertEquals("4821", (ch.last("unlock")!!["code"] as JsonPrimitive).content)
        val sent = ch.sent.size
        ch.agent(fail("locked"))                                    // another refusal meanwhile: not sent again
        assertEquals(sent, ch.sent.size)
        ch.agent(fail("wait", 90_000))
        assertEquals("wait", tab.codeProblem); assertEquals(90_000L, tab.codeWaitMs)
        assertNull(Consoles.codes[tab.machine.pubkey])
    }

    @Test fun backFromTheBackgroundTheTabSaysItIsCheckingUntilTheMachineAnswers() {
        val (tab, ch) = tab()
        val c = console("a", 1, 50, 20, watchers = 1, by = me)
        ch.agent(consoles()); ch.agent(attached(c))
        assertEquals(Consoles.Tab.State.OPEN, tab.state); assertFalse(tab.checking)
        val before = ch.sent.size
        tab.check()
        assertTrue(tab.checking)
        assertEquals("list", ch.types().last()); assertEquals(before + 1, ch.sent.size)
        ch.agent(consoles(c))                                        // any answer: the connection is alive
        assertFalse(tab.checking)
    }

    @Test fun aConsoleOnlyThisPhoneWatchesIsNotOnAnotherDevice() {
        // The phone's old session still attached on the machine (the app slept): it is ours.
        val (t, ch) = tab()
        ch.agent(consoles(console("a", 1, 80, 24, watchers = 1, watcher = other), console("b", 2, 80, 24, watchers = 1, watcher = me)))
        assertEquals("b", (ch.last("attach")!!["id"] as JsonPrimitive).content)
        assertEquals(0, t.othersWatching(t.consoles.first { it.id == "b" }))
        assertEquals(1, t.othersWatching(t.consoles.first { it.id == "a" }))
    }

    @Test fun closingTheConsoleOnScreenGoesToAnExistingOneEvenIfWatchedAndOpensOneOnlyIfItWasTheLast() {
        val (t, ch) = tab()
        val a = console("a", 1, 50, 20, watchers = 1, watcher = other)
        val c = console("c", 3, 50, 20, watchers = 1, by = me, watcher = me)
        ch.agent(consoles(a, c)); ch.agent(attached(c)); ch.agent(consoles(a, c))
        t.killConsole("c")
        assertEquals("a", (ch.last("attach")!!["id"] as JsonPrimitive).content)
        assertFalse(ch.types().contains("open"))

        val (t2, ch2) = tab()
        val only = console("x", 1, 50, 20, watchers = 1, by = me, watcher = me)
        ch2.agent(consoles()); ch2.agent(attached(only)); ch2.agent(consoles(only))
        val opens = ch2.types().count { it == "open" }
        t2.killConsole("x")
        assertEquals("it was the last one: a new one", opens + 1, ch2.types().count { it == "open" })
    }

    @Test fun thePanelGivesTheFolderAndTheTitleALineEachAndTheMachineOnlyWhenItIsAnother() {
        val me = "seyacat@loca"
        // Local: the machine line is left out, the folder leads.
        assertEquals(PanelLines(me, "~", null), panelLines("seyacat@loca: ~", "~", me))
        assertEquals(PanelLines(me, "~/p/dotrino", null), panelLines("seyacat@loca: ~/p/dotrino", null, me))   // an older agent
        assertEquals(PanelLines(me, "/mnt/sda1/Dotrino", "✳ Sefjr improvement"), panelLines("✳ Sefjr improvement", "/mnt/sda1/Dotrino", me))
        assertEquals(PanelLines(me, "~", "vim: notas.txt"), panelLines("vim: notas.txt", "~", me))
        // After an ssh the title names ANOTHER machine: that is shown.
        assertEquals(PanelLines("dotrino@proxy1", "~", "/var/www"), panelLines("dotrino@proxy1: /var/www", "~", me))
        assertEquals(PanelLines("dotrino@proxy1", "~", null), panelLines("dotrino@proxy1: ~", null, me))
        // Without knowing the machine's name, a host in the title is shown.
        assertEquals(PanelLines("seyacat@loca", "~", null), panelLines("seyacat@loca: ~", "~", null))
        assertEquals(PanelLines(null, "~", null), panelLines("", "~", null))
        assertEquals(PanelLines(null, null, null), panelLines("", null, null))
    }

    @Test fun aConsoleDroppedOnAnotherTakesItsPlace() {
        val ids = listOf("a", "b", "c", "d")
        assertEquals(DropTarget("a"), dropTarget(ids, "c", "a"))     // up: in front of it
        assertEquals(DropTarget("d"), dropTarget(ids, "a", "c"))     // down: behind it
        assertEquals(DropTarget(null), dropTarget(ids, "a", "d"))    // down to the last: the end
        assertEquals(null, dropTarget(ids, "b", "b"))
        assertEquals(null, dropTarget(ids, "x", "b"))
    }

    @Test fun thePanelKeepsTheMachinesOrderAndMovingAConsoleAsksTheMachine() {
        val (t, ch) = tab()
        val a = console("a", 1, 80, 24); val b = console("b", 2, 80, 24); val c = console("c", 3, 80, 24)
        ch.agent(consoles(c, a, b))                                  // someone ordered them by hand
        assertEquals("the machine's order, not by number", listOf("c", "a", "b"), t.consoles.map { it.id })
        ch.agent(buildJsonObject { put("type", "meta"); put("console", console("a", 1, 100, 30)) })
        assertEquals("news of one keeps its place", listOf("c", "a", "b"), t.consoles.map { it.id })
        t.move("b", "c")
        assertEquals("shown at once", listOf("b", "c", "a"), t.consoles.map { it.id })
        val m = ch.last("move")!!
        assertEquals("b", (m["id"] as JsonPrimitive).content); assertEquals("c", (m["before"] as JsonPrimitive).content)
        t.move("b", "a")
        assertEquals(listOf("c", "a", "b"), t.consoles.map { it.id })
        assertEquals("to the end: no `before`", null, ch.last("move")!!["before"])
        val sent = ch.sent.size
        t.move("b", "b")
        assertEquals("on itself nothing is asked", sent, ch.sent.size)
    }

    @Test fun theNoteIsThePersonsAndTheTaskIsTheProgramsEachInItsField() {
        val (t, ch) = tab()
        val c = buildJsonObject { console("a", 1, 80, 24).forEach { (k, v) -> put(k, v) }; put("note", "llamar a Ana"); put("task", "migrando\nfalta: probar") }
        ch.agent(consoles(c)); ch.agent(attached(c))
        assertEquals("llamar a Ana", t.current!!.note)
        assertEquals("the panel shows the task's first line", "migrando", t.current!!.aboutLine)

        t.setNote("llamar a Luis")
        assertEquals("only the note travels", "llamar a Luis", (ch.last("note")!!["text"] as JsonPrimitive).content)
        assertNull("the task is not sent with it", ch.last("note")!!["task"])
        assertEquals("shown at once", "llamar a Luis", t.current!!.note)
        assertEquals("and the task stays", "migrando\nfalta: probar", t.current!!.task)

        t.clearTask()
        assertEquals("", (ch.last("note")!!["task"] as JsonPrimitive).content)
        assertNull("removing the task does not send the note", ch.last("note")!!["text"])
        assertEquals("with no task, the panel shows the note", "llamar a Luis", t.current!!.aboutLine)

        // The machine's answer is what stays.
        ch.agent(buildJsonObject { put("type", "noted"); put("console", buildJsonObject { console("a", 1, 80, 24).forEach { (k, v) -> put(k, v) }; put("note", "de la máquina"); put("task", "") }) })
        assertEquals("de la máquina", t.current!!.note)
    }

    @Test fun aMachineThatKeepsNoNotesSaysNothingOfThem() {
        val (t, ch) = tab()
        val c = console("a", 1, 80, 24)
        ch.agent(consoles(c)); ch.agent(attached(c))
        assertNull(t.current!!.note); assertNull(t.current!!.task); assertNull(t.current!!.aboutLine)
    }

    @Test fun aConsoleThatFinishesIsSaidOnceAndOneAlreadyFinishedIsNot() {
        fun done(c: JsonObject, at: Long?) = JsonObject(c + ("doneAt" to (at?.let { JsonPrimitive(it) } ?: kotlinx.serialization.json.JsonNull)))
        fun list(vararg c: JsonObject) = buildJsonObject { put("type", "consoles"); put("list", buildJsonArray { c.forEach { add(it) } }) }
        val ch = FakeChannel()
        val tab = Consoles.Tab(Machine(other, "PC"), me) { it() }
        var rang = 0
        tab.onDone = { rang++ }
        tab.bind(ch, 50, 20, null)
        val a = console("a", 1, 80, 24, watchers = 1); val b = console("b", 2, 80, 24)
        // Opening: «a» was already finished. Not news.
        ch.agent(list(done(a, 10), b)); assertEquals(0, rang)
        // «b» finishes while the app is open: once, however many times the list comes.
        ch.agent(list(done(a, 10), done(b, 20))); assertEquals(1, rang)
        ch.agent(list(done(a, 10), done(b, 20))); assertEquals(1, rang)
        // Attended and finished again, told by the machine's push of that console.
        ch.agent(list(done(a, 10), done(b, null))); assertEquals(1, rang)
        ch.agent(buildJsonObject { put("type", "meta"); put("console", done(b, 30)) }); assertEquals(2, rang)
    }

    // ---------- An image for whatever runs in the console ----------

    private fun openTab(): Pair<Consoles.Tab, FakeChannel> {
        val (t, ch) = tab()
        ch.agent(consoles(console("a", 1, 80, 24)))
        ch.agent(attached(console("a", 1, 50, 20, watchers = 1, by = me)))
        ch.sent.clear()
        return t to ch
    }
    private fun filed(m: JsonObject, path: String? = null) = buildJsonObject {
        put("type", "filed"); put("up", m["up"]!!); put("seq", m["seq"]!!); if (path != null) put("path", path)
    }

    @Test fun anImageGoesInPiecesEachOneAcknowledgedAndTheLastSaysWhereItWasKept() {
        val (t, ch) = openTab()
        var got: Pair<String?, String?>? = null
        t.onImage = { path, problem -> got = path to problem }
        val bytes = ByteArray(FILE_CHUNK * 2 + 10) { (it % 251).toByte() }
        assertTrue(t.sendImage(bytes))
        assertTrue(t.sendingImage)
        assertFalse("one at a time", t.sendImage(bytes))
        assertEquals("the next piece waits for the acknowledgement", 1, ch.sent.size)
        val first = ch.sent[0]
        assertEquals("file", (first["type"] as JsonPrimitive).content)
        assertEquals(0, (first["seq"] as JsonPrimitive).content.toInt())
        assertNull(first["last"])
        ch.agent(filed(first)); ch.agent(filed(first))               // a repeated acknowledgement moves nothing
        assertEquals(2, ch.sent.size)
        ch.agent(filed(ch.sent[1]))
        assertEquals(3, ch.sent.size)
        assertEquals("true", (ch.sent[2]["last"] as JsonPrimitive).content)
        val whole = ch.sent.flatMap { java.util.Base64.getDecoder().decode((it["data"] as JsonPrimitive).content).toList() }.toByteArray()
        assertTrue("arrives whole", whole.contentEquals(bytes))
        assertNull(got)
        ch.agent(filed(ch.sent[2], "/home/me/uploads/img-1.jpg"))
        assertEquals("/home/me/uploads/img-1.jpg" to null, got)
        assertFalse(t.sendingImage)
    }

    @Test fun whatTheMachineRejectsIsSaidAndTheConsoleGoesOn() {
        val (t, ch) = openTab()
        var got: Pair<String?, String?>? = null
        t.onImage = { path, problem -> got = path to problem }
        assertTrue(t.sendImage(ByteArray(10)))
        ch.agent(buildJsonObject { put("type", "fail"); put("code", "not-image"); put("message", "file: that is not an image") })
        assertEquals(null to "not-image", got)
        assertEquals("the tab did not fail", Consoles.Tab.State.OPEN, t.state)
        assertFalse(t.sendingImage)
    }

    @Test fun aMachineThatNeverAnswersIsAnOlderTerminal() {
        val (t, _) = openTab()
        var got: Pair<String?, String?>? = null
        t.onImage = { path, problem -> got = path to problem }
        assertTrue(t.sendImage(ByteArray(10)))
        val before = t.imageProgress
        t.imageStalled()
        assertEquals(null to "timeout", got)
        assertEquals(before, t.imageProgress)
        got = null; t.imageStalled()
        assertNull("only once", got)
    }

    private fun fetched(m: JsonObject, bytes: ByteArray, size: Int, mtime: Double = 1730000000123.5, last: Boolean = false) = buildJsonObject {
        put("type", "fetched"); put("id", m["id"]!!); put("seq", m["seq"]!!); put("path", "/home/me/a.pdf"); put("name", "a.pdf")
        put("size", size); put("mtime", mtime); put("data", java.util.Base64.getEncoder().encodeToString(bytes)); if (last) put("last", true)
    }

    @Test fun aFileOfTheMachineComesInPiecesEachOneAskedAfterThePrevious() {
        val (t, ch) = openTab()
        var got: Pair<Fetched?, String?>? = null
        t.onFetch = { f, problem -> got = f to problem }
        assertTrue(t.fetchFile("./a.pdf"))
        assertTrue(t.fetching)
        assertFalse("one at a time", t.fetchFile("./b.pdf"))
        assertFalse("nor an image meanwhile", t.sendImage(ByteArray(10)))
        val first = ch.sent.single()
        assertEquals("fetch", (first["type"] as JsonPrimitive).content)
        assertEquals("./a.pdf", (first["path"] as JsonPrimitive).content)
        assertEquals(0, (first["seq"] as JsonPrimitive).content.toInt())
        ch.agent(fetched(first, byteArrayOf(1, 2, 3), 5))
        assertEquals(1, (ch.sent[1]["seq"] as JsonPrimitive).content.toInt())
        assertNull(got)
        ch.agent(fetched(ch.sent[1], byteArrayOf(4, 5), 5, last = true))
        val f = got!!.first!!
        assertEquals("a.pdf", f.name); assertEquals("/home/me/a.pdf", f.path)
        assertTrue(f.bytes.contentEquals(byteArrayOf(1, 2, 3, 4, 5)))
        assertFalse(t.fetching)
    }

    @Test fun aFileThatChangesOnTheWayStops() {
        val (t, ch) = openTab()
        var got: Pair<Fetched?, String?>? = null
        t.onFetch = { f, problem -> got = f to problem }
        assertTrue(t.fetchFile("/tmp/x"))
        ch.agent(fetched(ch.sent[0], byteArrayOf(1), 3))
        ch.agent(fetched(ch.sent[1], byteArrayOf(2), 3, mtime = 2.0))
        assertEquals(null to "changed", got)
        assertFalse(t.fetching)
    }

    @Test fun whatTheMachineDoesNotSendIsSaidAndTheConsoleGoesOn() {
        val (t, ch) = openTab()
        var got: Pair<Fetched?, String?>? = null
        t.onFetch = { f, problem -> got = f to problem }
        assertTrue(t.fetchFile("/nope"))
        ch.agent(buildJsonObject { put("type", "fail"); put("code", "no-file"); put("message", "no such file: /nope") })
        assertEquals(null to "no-file", got)
        assertEquals(Consoles.Tab.State.OPEN, t.state)
        assertTrue(t.fetchFile("/again"))
        t.fetchStalled()
        assertEquals(null to "timeout", got)
    }

    // ---------- The machine turns this phone away; too big for the server ----------

    private fun refused(said: String, code: String = "refused") = com.dotrino.sdk.RemoteAgent.RemoteAgentError(said, code)

    @Test fun aRefusalIsReadFromTheGreetingAndFromAnOpenSession() {
        assertEquals("missing-cap", refusalOf(refused("unauthorized: missing-cap terminal")))
        assertEquals("missing-cap", refusalOf(refused("unauthorized: missing-cap", "unauthorized")))
        assertEquals("blocked", refusalOf(refused("unauthorized: blocked")))
        assertEquals("not-in-record", refusalOf(refused("unauthorized: not-in-record")))
        assertNull(refusalOf(refused("incomplete handshake")))
        assertNull(refusalOf(refused("unknown or expired session", "unknown-session")))
        assertNull(refusalOf(Exception("unauthorized: missing-cap")))
        assertTrue(errorText(refused("unauthorized: missing-cap terminal")).contains("+terminal"))
        assertEquals("incomplete handshake", errorText(refused("incomplete handshake")))
    }

    @Test fun withoutThePermissionTheTabSaysItAndDoesNotKeepTrying() {
        val t = Consoles.Tab(Machine(other, "PC"), me) { it() }
        var fail: (Exception) -> Unit = {}
        t.bind(object : Channel {
            override fun send(payload: JsonObject) {}
            override fun onMessage(l: (JsonObject) -> Unit): () -> Unit = {}
            override fun onError(l: (Exception) -> Unit): () -> Unit { fail = l; return {} }
            override fun close() {}
        }, 50, 20, null)
        fail(refused("unauthorized: missing-cap", "unauthorized"))
        assertEquals(Consoles.Tab.State.FAILED, t.state); assertEquals("missing-cap", t.note)
    }

    @Test fun aPieceTooBigForTheServerIsNotTakenForADroppedConnection() {
        val t = Consoles.Tab(Machine(other, "PC"), me) { it() }
        var big = false
        var say: (JsonObject) -> Unit = {}
        t.bind(object : Channel {
            override fun send(payload: JsonObject) { if (big) throw com.dotrino.sdk.Mailbox.MailboxError("too big", NEEDS_DIRECT) }
            override fun onMessage(l: (JsonObject) -> Unit): () -> Unit { say = l; return {} }
            override fun onError(l: (Exception) -> Unit): () -> Unit = {}
            override fun close() {}
        }, 50, 20, null)
        say(attached(console("a", 1, 50, 20, watchers = 1, by = me)))
        big = true
        var image: String? = null; var file: String? = null
        t.onImage = { _, problem -> image = problem }; t.onFetch = { _, problem -> file = problem }
        assertTrue(t.sendImage(ByteArray(10))); assertTrue(t.fetchFile("/tmp/x"))
        assertEquals(NEEDS_DIRECT, image); assertEquals(NEEDS_DIRECT, file)
    }

    @Test fun everyTextIsInBothLanguages() { assertEquals(emptySet<String>(), I18n.missing()) }

    @Test fun withoutAConsoleOnScreenNoImageStarts() {
        val (t, ch) = tab()
        assertFalse(t.sendImage(ByteArray(10)))
        assertFalse(ch.types().contains("file"))
    }

    @Test fun whatGoesAsItIsAndWhatIsReduced() {
        assertTrue(Images.goesAsIs("image/png", 200_000))
        assertFalse("a phone's photo is reduced", Images.goesAsIs("image/jpeg", 5_000_000))
        assertFalse("a kind the machine does not keep is converted", Images.goesAsIs("image/heic", 200_000))
        assertEquals(Images.MAX_SIDE to 1500, Images.fitSide(4000, 3000))
        assertEquals("never enlarged", 800 to 600, Images.fitSide(800, 600))
        assertEquals("/home/me/img-1.jpg", Images.typedPath("/home/me/img-1.jpg"))
        assertEquals("'/home/my user/img.jpg'", Images.typedPath("/home/my user/img.jpg"))
    }
}
