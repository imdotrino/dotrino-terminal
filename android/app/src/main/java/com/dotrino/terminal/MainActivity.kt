package com.dotrino.terminal

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.dotrino.sdk.DotrinoRing
import com.dotrino.sdk.ui.DotrinoLocale
import com.dotrino.sdk.ui.DotrinoTopbar
import com.dotrino.sdk.ui.DotrinoWebActivity
import com.dotrino.sdk.ui.IdentityRequired
import com.dotrino.terminal.term.Links
import com.dotrino.terminal.term.TerminalView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * The app: your machines and, from there, their consoles in tabs. «Back» from a console
 * returns to the machines (the consoles stay open); from the machines, leaves. Plain native
 * views. The consoles themselves live in [Consoles], not here: turning the phone keeps them.
 */
private const val PICK_IMAGE = 41

class MainActivity : Activity() {
    private companion object {
        /** How far the current console's arrow sticks out of the panel's edge, in dp. */
        const val ARROW_DP = 6
        const val WIKI = "https://wiki.dotrino.com"
        /** The keys a phone keyboard lacks. A name [TerminalView.key] knows, or a literal character. */
        val EXTRA_KEYS = listOf("esc", "tab", "shift", "ctrl", "alt", "up", "down", "left", "right", "home", "end", "pgup", "pgdn", "-", "/", "|", "~")
        val KEY_LABELS = mapOf("esc" to "Esc", "tab" to "Tab", "up" to "↑", "down" to "↓", "left" to "←", "right" to "→", "home" to "Home", "end" to "End", "pgup" to "PgUp", "pgdn" to "PgDn")
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var content: FrameLayout? = null
    private var status: TextView? = null
    /** The tab on screen; null = the machines list. */
    private var active: Consoles.Tab? = null
    private var view: TerminalView? = null
    private var tabStrip: LinearLayout? = null
    private var tabNote: TextView? = null
    private var modKeys = HashMap<String, TextView>()
    private var machines: List<Machine>? = null
    private var problem: String? = null

    override fun attachBaseContext(base: Context) = super.attachBaseContext(DotrinoLocale.wrap(base))

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The same on every Android version: the app draws to the edges and pads itself (`shell`).
        window.setDecorFitsSystemWindows(false)
        I18n.load(this)
        setContentView(shell())
        Consoles.onChange = { refresh() }
        // A console that finishes while the app is open sounds with the "done" trino (not the
        // notification one, so they can be told apart by ear), whatever is on screen. The low one:
        // the original was far too loud next to a terminal.
        Consoles.onDone = { DotrinoRing.playDone(applicationContext, DotrinoRing.Level.LOW) }
        boot()
        runCatching { connectivity.registerDefaultNetworkCallback(netBack) }
    }

    override fun onResume() {
        super.onResume()
        // Coming back (from another app, from the lock screen), the margins are asked again.
        window.decorView.requestApplyInsets()
        if (Consoles.profile == null && !Consoles.demo) boot()
    }
    // Back from the background the connection is checked at once, and it is said on screen.
    private var wasStopped = false
    override fun onStop() { super.onStop(); wasStopped = true; Consoles.front(false) }
    override fun onStart() { super.onStart(); Consoles.front(true); if (wasStopped) { wasStopped = false; Consoles.wake() } }
    override fun onDestroy() { runCatching { connectivity.unregisterNetworkCallback(netBack) }; scope.cancel(); super.onDestroy() }

    // The network came back (wifi ↔ mobile data, out of a tunnel): what was lost comes back now.
    private val connectivity by lazy { getSystemService(android.net.ConnectivityManager::class.java) }
    private val netBack = object : android.net.ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: android.net.Network) = Consoles.networkBack()
    }

    @Deprecated("Activity without AndroidX: the back button still comes here")
    override fun onBackPressed() {
        if (drawer != null) { openDrawer(false); return }
        if (active != null) { active = null; render(); return }
        @Suppress("DEPRECATION") super.onBackPressed()
    }

    // ---------- the frame ----------

    private fun shell(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(col(R.color.t_bg))
        // THE SYSTEM'S MARGINS ARE APPLIED HERE, BY HAND: the bars, the cutout and the keyboard, as
        // padding of the whole screen. `fitsSystemWindows` left it to the system's legacy path, and
        // on a tablet the console stayed taller than what was visible (its last rows under the
        // keyboard or the taskbar) until the keyboard was opened or closed again; ⤢ could not fix
        // it because the view really measured that much.
        setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
            val ime = insets.getInsets(android.view.WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            android.view.WindowInsets.CONSUMED
        }
        // A screen put in place later (after the profile loads) must hear the margins too.
        addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) { v.requestApplyInsets() }
            override fun onViewDetachedFromWindow(v: View) {}
        })
        addView(DotrinoTopbar(this@MainActivity, repo = "imdotrino/dotrino-terminal",
            brand = DotrinoTopbar.Brand("Terminal", R.drawable.terminal_brand),
            profile = Consoles.profile?.topbar(),
        ) { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://dotrino.com/"))) }.view)
        // The status («Conectando…», «Sin conexión») FLOATS over the content, at the top. As a row of
        // the column it pushed everything down when it showed, and the console changed size.
        // Rule (owner, 2026-10-07): nothing that comes and goes may change the console's size.
        status = label("", 13f, col(R.color.t_text)).apply {
            tag = "status"; setPadding(px(14), px(7), px(14), px(7)); visibility = View.GONE
            background = rounded(col(R.color.t_panel2), px(14), px(1), col(R.color.t_line)); elevation = px(6).toFloat()
        }
        content = FrameLayout(this@MainActivity)
        addView(FrameLayout(this@MainActivity).apply {
            addView(content, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(status, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = px(8); marginStart = px(24); marginEnd = px(24) })
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    }

    private fun boot() {
        if (Consoles.demo) { setContentView(shell()); active = Consoles.tabs.lastOrNull(); render(); return }
        if (!IdentityRequired.check(this)) { showProblem(t("boot.noIdentityApp")); return }
        scope.launch {
            try {
                Consoles.boot(this@MainActivity)
                setContentView(shell())                              // the bar again, now with the profile
                render()
                loadMachines()
            } catch (e: Consoles.BootError) {
                when (e.code) {
                    "no-identity-app" -> { IdentityRequired.show(this@MainActivity); showProblem(t("boot.noIdentityApp")) }
                    "no-profile", "no-profile-keys" -> showProblem(t("boot.noProfile"), profileActions = true)
                    "no-vault" -> showProblem(t("boot.noVault"), vaultAction = true)
                    else -> showProblem(e.message ?: e.code)
                }
            } catch (e: Exception) { showProblem(e.message ?: e.toString()) }
        }
    }

    private fun showProblem(msg: String, profileActions: Boolean = false, vaultAction: Boolean = false) {
        val c = content ?: return
        c.removeAllViews()
        c.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setPadding(px(32), px(32), px(32), px(32))
            add(label(msg, 16f, col(R.color.t_muted)).apply { gravity = Gravity.CENTER })
            val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
            if (profileActions) {
                add(pill(t("boot.create"), filled = true) { DotrinoWebActivity.open(this@MainActivity, DotrinoTopbar.CREATE_URL) }.apply { tag = "create-profile" }, top = 20, width = wrap)
                add(pill(t("boot.adopt")) { DotrinoWebActivity.open(this@MainActivity, DotrinoTopbar.ADOPT_URL) }.apply { tag = "adopt-profile" }, top = 12, width = wrap)
            }
            if (vaultAction) add(pill(t("boot.connectVault"), filled = true) { DotrinoWebActivity.open(this@MainActivity, DotrinoTopbar.ADOPT_URL) }.apply { tag = "connect-vault" }, top = 20, width = wrap)
            add(pill(t("boot.retry"), filled = !profileActions && !vaultAction) { Consoles.forget(); boot() }.apply { tag = "retry" }, top = 20, width = wrap)
        }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    /** Something in [Consoles] changed: the bar's status always; the screen, only what it shows. */
    private fun refresh() {
        status?.apply {
            when (Consoles.link) {
                "online" -> visibility = View.GONE
                "connecting" -> { visibility = View.VISIBLE; text = t("link.connecting") }
                else -> { visibility = View.VISIBLE; text = t("link.offline") }
            }
        }
        val a = active
        if (a != null && a !in Consoles.tabs) { active = Consoles.tabs.lastOrNull(); render(); return }
        if (a != null) { renderTabs(); renderNote(); renderPanel(); renderAbout() } else if (Consoles.profile != null && problem == null) renderMachines()
    }

    private fun render() {
        if (Consoles.profile == null && !Consoles.demo) return
        if (active != null) renderTerminal() else renderMachines()
    }

    // ---------- your machines ----------

    private fun loadMachines() {
        machines = null; problem = null
        if (active == null) renderMachines()
        scope.launch {
            try { machines = Consoles.machines() } catch (e: Exception) { machines = emptyList(); problem = t("machines.error", "why" to (e.message ?: e.toString())) }
            if (active == null) renderMachines()
        }
    }

    private fun renderMachines() {
        val c = content ?: return
        view = null; tabStrip = null; tabNote = null; panel = null; drawer = null; drawerHost = null; poll?.cancel()
        val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(16), px(16), px(16), px(24)) }
        if (Consoles.tabs.isNotEmpty()) {
            body.add(pill(t("machines.open", "n" to Consoles.tabs.size), filled = true) { active = Consoles.tabs.last(); render() }.apply { tag = "open-consoles" })
        }
        body.add(label(t("machines.title"), 20f, bold = true), top = if (Consoles.tabs.isEmpty()) 0 else 20)
        val list = machines
        when {
            list == null -> body.add(label(t("machines.loading"), 15f, col(R.color.t_muted)), top = 12)
            list.isEmpty() -> {
                body.add(label(problem ?: t("machines.none"), 15f, col(R.color.t_muted)), top = 12)
                if (problem == null) body.add(pill(t("machines.howto")) { openWiki("terminal") }.apply { tag = "howto" }, top = 16, width = ViewGroup.LayoutParams.WRAP_CONTENT)
            }
            else -> for (m in list) body.add(machineRow(m), top = 12)
        }
        if (list != null) body.add(pill(t("machines.refresh")) { loadMachines() }.apply { tag = "refresh" }, top = 20, width = ViewGroup.LayoutParams.WRAP_CONTENT)
        c.removeAllViews()
        c.addView(ScrollView(this).apply { addView(body) })
    }

    private fun machineRow(m: Machine): View = card().apply {
        tag = "machine"; contentDescription = m.label
        isClickable = true; isFocusable = true
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(View(context).apply { background = rounded(col(R.color.t_online), px(5)) }, LinearLayout.LayoutParams(px(10), px(10)).apply { marginEnd = px(12) })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(label(m.label, 17f, bold = true))
                addView(label(m.id, 13f, col(R.color.t_muted)).apply { typeface = android.graphics.Typeface.MONOSPACE })
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(label("›", 24f, col(R.color.t_muted)))
        })
        setOnClickListener { enter(m) }
    }

    private fun openWiki(page: String) {
        val lang = if (I18n.lang == "en") "/en" else ""
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$WIKI$lang/herramientas/$page/")))
    }

    /** Into a machine: its tab if it is open; if not, a new one on a free console (or a new console). */
    private fun enter(m: Machine) {
        status?.apply { visibility = View.VISIBLE; text = t("machine.connecting", "name" to m.label) }
        scope.launch {
            try {
                // The size the console will have: the one on screen if there is one, or a first guess the view corrects.
                val tab = Consoles.enter(m, view?.cols ?: 80, view?.rows ?: 24)
                status?.visibility = View.GONE
                active = tab; render()
            } catch (e: Exception) {
                status?.apply { visibility = View.VISIBLE; text = t("machine.failed", "why" to errorText(e)) }
            }
        }
    }

    // ---------- a console ----------

    private var panel: LinearLayout? = null
    private var drawer: View? = null
    private var drawerHost: LinearLayout? = null
    private var stripHost: View? = null
    private var panelOpen = false
    private var poll: kotlinx.coroutines.Job? = null

    private fun renderTerminal() {
        val c = content ?: return
        val tab = active ?: return
        val tv = TerminalView(this).apply {
            tag = "terminal"
            onInput = { active?.input(it) }
            onResize = { cols, rows -> active?.screen(cols, rows) }
            onSelectionChanged = { renderCopyKey() }
            onModifiersChanged = { renderModifiers() }
            onImage = { uri, done -> attachImage(uri, done) }
            onLink = { link, x, y -> linkMenu(link, x, y) }
            terminal = tab.terminal
        }
        view = tv
        bindOutput()
        val strip = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL; setPadding(px(6), px(4), px(6), px(4)) }
        tabStrip = strip
        // What the tab has to say («Conectando…», «pide su clave»): a card floating OVER the console.
        // In the column it pushed the console down each time it showed, and the whole screen jumped.
        val note = label("", 14f, col(R.color.t_text)).apply {
            tag = "tab-note"; gravity = Gravity.CENTER
            setPadding(px(18), px(12), px(18), px(12))
            background = rounded(col(R.color.t_panel2), px(14), px(1), col(R.color.t_line))
            elevation = px(6).toFloat(); visibility = View.GONE
        }
        tabNote = note
        // The consoles panel, as in the PWA: a strip on the left; open, it slides over the console
        // (on a phone, pushing the console aside would change its size).
        val side = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(5), px(4), 0, px(4)) }
        panel = side
        // «What it is about»: a translucent card floating at the top right of the console.
        val about = LinearLayout(this).apply { tag = "about"; orientation = LinearLayout.VERTICAL; visibility = View.GONE; elevation = px(4).toFloat() }
        aboutCard = about
        val stage = FrameLayout(this).apply {
            addView(tv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(about, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END).apply { topMargin = px(6); marginEnd = px(6); marginStart = px(40) })
            addView(note, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply { marginStart = px(24); marginEnd = px(24) })
        }
        // The strip scrolls with the finger: nothing is sorted here (owner, 2026-10-07; sorting is the
        // open panel's grip).
        val stripScroll = ScrollView(this).apply { isVerticalScrollBarEnabled = false; background = panelWithGutter(); addView(side) }
        stripHost = stripScroll
        val body = LinearLayout(this).apply {
            addView(stripScroll, LinearLayout.LayoutParams(px(40 + ARROW_DP), ViewGroup.LayoutParams.MATCH_PARENT))
            addView(stage, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        }
        // The open panel takes the strip's place, BESIDE the console (owner, 2026-10-07): it does
        // change the console's size, on purpose — over it, it covered what was being read.
        val row = body
        drawerHost = body
        c.removeAllViews()
        c.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(HorizontalScrollView(context).apply { isHorizontalScrollBarEnabled = false; setBackgroundColor(col(R.color.t_panel)); addView(strip) })
            addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
            addView(composeBar())
            addView(extraKeys())
        })
        drawer = null
        renderTabs(); renderNote(); renderPanel(); renderAbout()
        if (composing) composeInput?.let { it.requestFocus(); ime().showSoftInput(it, 0) } else tv.showKeyboard()
        // The panel says what happens on the machine (other screens, titles): ask every 2 s while on screen.
        poll?.cancel()
        poll = scope.launch { while (true) { kotlinx.coroutines.delay(2_000); if (view === tv) active?.list() else break } }
    }

    private fun bindOutput() {
        for (tab in Consoles.tabs) { tab.onOutput = {}; tab.onBell = {}; tab.onGone = { toast(t("tab.goneNew")) } }
        active?.onOutput = { view?.onOutput() }
    }

    /** The tabs: one per machine. */
    private fun renderTabs() {
        val strip = tabStrip ?: return
        strip.removeAllViews()
        for (tab in Consoles.tabs) {
            val on = tab === active
            strip.addView(LinearLayout(this).apply {
                tag = "tab"; gravity = Gravity.CENTER_VERTICAL
                background = rounded(col(if (on) R.color.t_panel2 else R.color.t_panel), px(10), px(1), col(if (on) R.color.t_accent else R.color.t_line))
                setPadding(px(10), px(3), px(2), px(3))
                val dot = when (tab.state) { Consoles.Tab.State.OPEN -> R.color.t_online; Consoles.Tab.State.CONNECTING, Consoles.Tab.State.LOST -> R.color.t_muted; else -> R.color.t_danger }
                addView(View(context).apply { background = rounded(col(dot), px(4)) }, LinearLayout.LayoutParams(px(7), px(7)).apply { marginEnd = px(6) })
                addView(label(tab.label.take(20), 12f, col(R.color.t_text), bold = true))
                addView(label("×", 15f, col(R.color.t_muted)).apply {
                    tag = "tab-close"; contentDescription = t("tab.close"); setPadding(px(8), 0, px(6), 0)
                    setOnClickListener { tab.leave() }
                })
                setOnClickListener { if (active !== tab) { active = tab; render() } }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = px(4) })
        }
        strip.addView(label("＋", 16f, col(R.color.t_text)).apply {
            tag = "tab-new"; contentDescription = t("tab.new"); setPadding(px(10), px(2), px(10), px(2))
            setOnClickListener { active = null; render(); loadMachines() }
        })
    }

    private fun sizeWho(tab: Consoles.Tab, c: ConsoleInfo): String = when {
        tab.sizeIsMine(c) -> t("size.here")
        c.sizeBy?.origin == "local" -> t("size.window")
        else -> t("size.device")
    }

    /** Where a console is, said for this screen (the same words as the PWA's panel). */
    private fun where(tab: Consoles.Tab, c: ConsoleInfo): String {
        val mine = c.id == tab.consoleId
        val others = tab.othersWatching(c)
        var w = when {
            c.watchedLocally -> t("where.local")
            others > 0 -> t("where.other")
            mine -> t("where.here")
            else -> t("where.free")
        }
        if (!mine && c.sizeBy != null && c.watchers > 1) w += " · ${t("size.label")}: ${sizeWho(tab, c)}"
        return w
    }

    /** ⤢ as a small button: the console takes this screen's size when pressed. */
    private fun sizeButton(tab: Consoles.Tab): View {
        val n = tab.number
        return android.widget.ImageView(this).apply {
            tag = "size"; setImageResource(R.drawable.ic_size)
            setColorFilter(col(R.color.t_muted))
            imageAlpha = if (n == null) 70 else 255
            setPadding(px(7), px(7), px(7), px(7)); scaleType = android.widget.ImageView.ScaleType.CENTER_INSIDE
            contentDescription = t("size.use", "n" to (n ?: ""))
            isEnabled = n != null
            setOnClickListener { takeSize(tab) }
        }
    }

    private fun takeSize(tab: Consoles.Tab) {
        val n = tab.number ?: return
        tab.useMySize()
        // Said out loud: if this screen already had the size, nothing else changes on screen.
        toast(t("size.usedNow", "n" to n, "cols" to tab.screenCols, "rows" to tab.screenRows))
        scope.launch { kotlinx.coroutines.delay(300); tab.list() }
    }

    private fun actColor(c: ConsoleInfo): Int? = when (c.activity) {
        ConsoleInfo.Activity.BUSY -> R.color.t_busy
        ConsoleInfo.Activity.DONE -> R.color.t_online
        ConsoleInfo.Activity.IDLE -> null
    }

    private fun actText(c: ConsoleInfo): String = when (c.activity) {
        ConsoleInfo.Activity.BUSY -> " · " + t("act.busy")
        ConsoleInfo.Activity.DONE -> " · " + t("act.done")
        ConsoleInfo.Activity.IDLE -> ""
    }

    /**
     * The arrow of the current console: a triangle that comes out of the panel's edge, level with
     * its console, pointing at the terminal. It lives in a gutter of ARROW_DP beside the panel,
     * painted with the terminal's background, and scrolls with its row.
     */
    private fun arrow(): View = object : View(this) {
        private val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { color = col(R.color.t_accent) }
        private val path = android.graphics.Path()
        override fun onDraw(canvas: android.graphics.Canvas) {
            path.reset(); path.moveTo(0f, 0f); path.lineTo(width.toFloat(), height / 2f); path.lineTo(0f, height.toFloat()); path.close()
            canvas.drawPath(path, paint)
        }
    }.apply { tag = "current-arrow" }

    /** The panel's background, leaving the arrow's gutter in the terminal's colour. */
    private fun panelWithGutter() = android.graphics.drawable.LayerDrawable(arrayOf(
        android.graphics.drawable.ColorDrawable(col(R.color.t_bg)), android.graphics.drawable.ColorDrawable(col(R.color.t_panel)),
    )).apply { setLayerInset(1, 0, 0, px(ARROW_DP), 0) }

    private fun renderPanel() {
        if (dragging != null) return        // mid-drag the panel is not redrawn: it would take the row away
        val side = panel ?: return
        val tab = active ?: return
        side.removeAllViews()
        // ALL the strip's buttons the same height (44 dp) and each with a subtle background that
        // shows its area (owner, 2026-10-07).
        fun btn(text: String, tagName: String, desc: String, onClick: () -> Unit) = label(text, 15f, col(R.color.t_text)).apply {
            tag = tagName; contentDescription = desc; gravity = Gravity.CENTER
            background = rounded(col(R.color.t_panel2), px(6)); isClickable = true
            setOnClickListener { onClick() }
        }
        side.addView(btn("»", "panel-open", t("panel.open")) { openDrawer(true) }, LinearLayout.LayoutParams(px(30), px(44)).apply { topMargin = px(3) })
        side.addView(btn("+", "console-new", t("console.new")) { tab.switchTo(null) }, LinearLayout.LayoutParams(px(30), px(44)).apply { topMargin = px(3) })
        side.addView(sizeButton(tab).apply { if (background == null) background = rounded(col(R.color.t_panel2), px(6)) }, LinearLayout.LayoutParams(px(30), px(44)).apply { topMargin = px(3) })
        for (c in tab.consoles) {
            val on = c.id == tab.consoleId
            // Amber while something works in it, green when it finished and nobody looked (as the PWA's panel).
            val act = actColor(c)
            val row = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
            row.addView(label("${c.n}", 13f, col(if (on) R.color.t_on_accent else act ?: R.color.t_text), bold = on || act != null).apply {
                tag = "console-${c.n}"; contentDescription = c.title.ifBlank { t("console.n", "n" to c.n) } + actText(c)
                gravity = Gravity.CENTER; setPadding(0, px(5), 0, px(5))
                background = when {
                    on && act != null -> rounded(col(R.color.t_accent), px(6), px(2), col(act))
                    on -> rounded(col(R.color.t_accent), px(6))
                    act != null -> rounded(col(R.color.t_panel2), px(6), px(1), col(act))
                    else -> rounded(col(R.color.t_panel2), px(6))
                }
                setOnClickListener { tab.switchTo(c.id) }
                setOnLongClickListener { consoleActions(tab, c); true }
                // Tall (44 dp): at 30 they were hard to hit (owner, 2026-10-07).
            }, LinearLayout.LayoutParams(px(30), px(44)))
            if (on) row.addView(arrow(), LinearLayout.LayoutParams(px(ARROW_DP), px(ARROW_DP * 2)).apply { marginStart = px(5) })
            side.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(3) })
        }
        if (panelOpen) openDrawer(true)
    }

    /**
     * Marks, while `id` is dragged, where it would land among `rows`: the dragged one fades and a
     * 2 px line of the accent colour goes above the target (it lands in front) or below (behind).
     */
    private fun marker(id: String, rows: List<Pair<String, View>>): (String?) -> Unit = { target ->
        for ((rid, row) in rows) {
            row.alpha = if (rid == id) 0.5f else 1f
            val to = if (rid == target) dropTarget(rows.map { it.first }, id, rid) else null
            row.foreground = to?.let {
                val gap = (row.height - px(2)).coerceAtLeast(0)
                if (it.before == rid) android.graphics.drawable.InsetDrawable(android.graphics.drawable.ColorDrawable(col(R.color.t_accent)), 0, 0, 0, gap)
                else android.graphics.drawable.InsetDrawable(android.graphics.drawable.ColorDrawable(col(R.color.t_accent)), 0, gap, 0, 0)
            }
        }
    }

    /** The row of `rows` under the finger (screen y); above the first or below the last, that one. */
    private fun rowAt(rows: List<Pair<String, View>>, rawY: Float): String? {
        val at = IntArray(2)
        return (rows.firstOrNull { (_, row) -> row.getLocationOnScreen(at); rawY < at[1] + row.height } ?: rows.lastOrNull())?.first
    }

    /** Ends a drag of `id`: the marks go, and the console moves if it was dropped on another. */
    private fun dropped(tab: Consoles.Tab, id: String, rows: List<Pair<String, View>>, target: String?) {
        dragging = null
        for ((_, row) in rows) { row.alpha = 1f; row.foreground = null }
        if (target != null && target != id) tab.move(id, target) else renderPanel()
    }

    /** The console being dragged in the open panel to change its place, or null. */
    private var dragging: String? = null

    /**
     * The grip of a console's row: dragging it up or down moves the console in the panel (dropped
     * on another, it takes its place). A line marks where it would land. A grip and not the row
     * itself, so the row still opens the console, long-presses for its actions and scrolls the panel.
     */
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun grip(tab: Consoles.Tab, id: String, rows: List<Pair<String, View>>): View = label("⠿", 15f, col(R.color.t_muted)).apply {
        // Wide enough for a finger (it is the only thing that drags: the row opens and scrolls).
        tag = "console-grip"; contentDescription = t("console.move"); gravity = Gravity.CENTER; minWidth = px(36); setPadding(px(6), px(14), px(4), px(14))
        var over: String? = null
        val mark = marker(id, rows)
        setOnTouchListener { v, e ->
            when (e.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN -> { dragging = id; over = null; v.parent?.requestDisallowInterceptTouchEvent(true); mark(null); true }
                android.view.MotionEvent.ACTION_MOVE -> { over = rowAt(rows, e.rawY); mark(over); true }
                android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
                    dropped(tab, id, rows, over.takeIf { e.actionMasked == android.view.MotionEvent.ACTION_UP }); over = null; true
                }
                else -> false
            }
        }
    }

    /** The open panel: beside the console, in the strip's place, with the titles, where each one is, and who has the size. */
    private fun openDrawer(open: Boolean) {
        val stage = drawerHost ?: return
        drawer?.let { stage.removeView(it) }; drawer = null
        panelOpen = open
        stripHost?.visibility = if (open) View.GONE else View.VISIBLE
        if (!open) return
        val tab = active ?: return
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(8), px(6), 0, px(10)) }
        list.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(label("«", 16f, col(R.color.t_text)).apply { tag = "panel-close"; contentDescription = t("panel.close"); setPadding(px(6), px(4), px(10), px(4)); setOnClickListener { openDrawer(false) } })
            addView(label(t("panel.title"), 14f, bold = true))
        })
        list.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL; setPadding(px(6), px(6), 0, px(6))
            addView(label(t("console.new"), 13f, col(R.color.t_muted)), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(label("+", 17f).apply { tag = "drawer-new"; setPadding(px(12), 0, px(12), 0); setOnClickListener { tab.switchTo(null) } })
        })
        tab.current?.let { cur ->
            list.addView(LinearLayout(this).apply {
                gravity = Gravity.CENTER_VERTICAL; setPadding(px(6), px(4), 0, px(8))
                // Just the size (owner, 2026-10-07): who has it is what ⤢ lights up for.
                addView(label("${cur.cols}×${cur.rows}", 13f, col(R.color.t_muted)).apply { tag = "drawer-size" }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                addView(sizeButton(tab), LinearLayout.LayoutParams(px(32), px(32)))
            })
        }
        // What is above the consoles stops short of the arrow's gutter; the consoles' rows reach it.
        for (i in 0 until list.childCount) (list.getChildAt(i).layoutParams as LinearLayout.LayoutParams).marginEnd = px(8 + ARROW_DP)
        val rows = ArrayList<Pair<String, View>>()
        for (c in tab.consoles) {
            val on = c.id == tab.consoleId
            val line = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL; if (!on) setPadding(0, 0, px(ARROW_DP), 0) }
            line.addView(LinearLayout(this).apply {
                tag = "drawer-console"; gravity = Gravity.CENTER_VERTICAL
                rows.add(c.id to this)
                addView(grip(tab, c.id, rows))
                // The status as in the collapsed strip: a BORDER in its colour (amber = working,
                // green = finished), not only a coloured line of text.
                val act = actColor(c)
                background = when {
                    on && act != null -> rounded(col(R.color.t_accent_soft), px(8), px(2), col(act))
                    on -> rounded(col(R.color.t_accent_soft), px(8))
                    act != null -> rounded(col(R.color.t_panel), px(8), px(1), col(act))
                    else -> null
                }
                addView(LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL; setPadding(px(4), px(5), px(4), px(5))
                    // The number and the machine (`user@host`, always first) on the first row, as the
                    // PWA's panel; the folder and the title on their OWN rows, whole: cut to «…/…/nal»
                    // they said nothing. Neither the task nor the notes: those live only on the card.
                    val lines = panelLines(c.title, c.cwd, c.host)
                    addView(label((if (on) "● " else "") + "${c.n}" + (lines.host?.let { " · $it" } ?: ""), 13f, bold = true).apply {
                        tag = "drawer-host"; isSingleLine = true; ellipsize = android.text.TextUtils.TruncateAt.END
                    })
                    // ONE line each, never wrapped (a long path would push every row down); what does
                    // not fit is cut at the START, so the end — the folder you are in — stays.
                    fun oneLine(text: String, tagName: String, color: Int) = label(text, 12f, color).apply {
                        tag = tagName; setLineSpacing(0f, 1f); isSingleLine = true; ellipsize = android.text.TextUtils.TruncateAt.START
                    }
                    lines.dir?.let { addView(oneLine(it, "drawer-cwd", col(R.color.t_text))) }
                    lines.name?.let { addView(oneLine(it, "drawer-title", col(R.color.t_text))) }
                    addView(label(where(tab, c) + actText(c), 11f, col(R.color.t_muted)))
                    setOnClickListener { tab.switchTo(c.id) }
                    setOnLongClickListener { consoleActions(tab, c); true }
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                addView(label("×", 16f, col(R.color.t_muted)).apply { tag = "console-kill"; contentDescription = t("console.kill"); setPadding(px(10), px(4), px(8), px(4)); setOnClickListener { tab.killConsole(c.id) } })
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = px(8) })
            if (on) line.addView(arrow(), LinearLayout.LayoutParams(px(ARROW_DP), px(ARROW_DP * 2)))
            list.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(5) })
        }
        val d = ScrollView(this).apply { tag = "drawer"; background = panelWithGutter(); addView(list) }
        stage.addView(d, 0, LinearLayout.LayoutParams(px(270 + ARROW_DP), ViewGroup.LayoutParams.MATCH_PARENT))
        drawer = d
    }

    /** Long press on a console of the panel: what can be done with it. */
    private fun consoleActions(tab: Consoles.Tab, c: ConsoleInfo) {
        val (dialog, body) = sheet(c.title.ifBlank { t("console.n", "n" to c.n) }.let { "${c.n} · " + shortTitle(it) })
        if (c.id != tab.consoleId) body.add(pill(t("console.openHere"), filled = true) { dialog.dismiss(); tab.switchTo(c.id) }.apply { tag = "open-here" }, top = 8)
        body.add(pill(t("console.kill")) { dialog.dismiss(); tab.killConsole(c.id) }.apply { tag = "kill" }, top = 10)
        dialog.show()
    }

    // ---------- what the console is about ----------
    //
    // The same card as the PWA and the desktop: the console's title, the task the program inside
    // set (read and removed here, never edited) and the person's note (edited in a sheet). It
    // starts OPEN (owner, 2026-10-10); folded it is one line — the task. Folding is remembered.

    private var aboutCard: LinearLayout? = null
    private var aboutSays: List<Any?>? = null
    private var aboutFolded: Boolean
        get() = prefs.getBoolean("aboutFolded", false)
        set(v) { prefs.edit().putBoolean("aboutFolded", v).apply() }

    /**
     * A bigger area to touch, the same size to look at (owner, 2026-10-10: folding it on a phone was
     * hard): touches around [v], up to [dp] away and inside its parent, count as touches on it.
     */
    private fun widerTouch(v: View, dp: Int = 16, host: ViewGroup? = v.parent as? ViewGroup) {
        host ?: return
        host.post {
            if (!v.isAttachedToWindow) return@post
            val r = android.graphics.Rect(0, 0, v.width, v.height)
            host.offsetDescendantRectToMyCoords(v, r)
            r.inset(-px(dp), -px(dp))
            host.touchDelegate = android.view.TouchDelegate(r, v)
        }
    }

    private fun renderAbout() {
        val box = aboutCard ?: return
        val tab = active ?: return
        val c = tab.current
        val shown = c != null && tab.state == Consoles.Tab.State.OPEN
        // Built again only when what it says changed: the panel asks the machine every 2 s, and
        // rebuilding the card each time threw away a selection being made in its text.
        val says = if (!shown) null else listOf(box.hashCode(), aboutFolded, I18n.lang, c!!.id, c.n, c.title, c.cwd, c.host, where(tab, c), c.task, c.note)
        if (says == aboutSays && box.childCount > 0 == shown) return
        aboutSays = says
        box.removeAllViews()
        if (c == null || !shown) { box.visibility = View.GONE; return }
        box.visibility = View.VISIBLE
        val glass = (0xC8 shl 24) or (col(R.color.t_panel2) and 0xFFFFFF)
        if (aboutFolded) {
            // One line: what it is about (or just «i» when nothing is written).
            box.background = rounded(glass, px(14), px(1), col(R.color.t_line))
            box.setPadding(px(10), px(5), px(10), px(5))
            box.addView(label(c.aboutLine ?: "i", 12f, col(R.color.t_text), bold = c.aboutLine == null).apply {
                tag = "about-show"; contentDescription = t("about.show")
                isSingleLine = true; ellipsize = android.text.TextUtils.TruncateAt.END; maxWidth = px(190)
            })
            box.setOnClickListener { aboutFolded = false; renderAbout() }
            widerTouch(box, 14)
            return
        }
        (box.parent as? View)?.touchDelegate = null
        box.touchDelegate = null
        box.setOnClickListener(null); box.isClickable = true      // a touch on the card does not reach the console
        box.background = rounded(glass, px(14), px(1), col(R.color.t_accent_soft))
        box.setPadding(px(10), px(8), px(10), px(8))
        val width = px(minOf(260, resources.configuration.screenWidthDp - 110))
        fun line() = View(this).apply { setBackgroundColor(col(R.color.t_line)) }
        box.addView(LinearLayout(this).apply {
            isBaselineAligned = false
            addView(label("${c.n}", 12f, col(R.color.t_on_accent), bold = true).apply { background = rounded(col(R.color.t_accent), px(5)); setPadding(px(6), 0, px(6), 0) })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL; setPadding(px(7), 0, px(4), 0)
                // On top, the same lines as the open panel: user@host, folder and the program's title.
                val lines = panelLines(c.title, c.cwd, c.host).let { l -> listOfNotNull(l.host, l.dir, l.name) }.ifEmpty { listOf(t("about.untitled")) }
                addView(label(lines.joinToString("\n"), 12f, bold = true).apply { tag = "about-title"; maxLines = 6; setTextIsSelectable(true) })
                addView(label(where(tab, c), 11f, col(R.color.t_muted)).apply { tag = "about-where" })
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(label("–", 15f, col(R.color.t_muted)).apply {
                tag = "about-hide"; contentDescription = t("about.hide"); gravity = Gravity.CENTER
                setPadding(px(10), 0, px(6), px(4)); setOnClickListener { aboutFolded = true; renderAbout() }
            }.also { b -> widerTouch(b, 22, box) })
        }, LinearLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT))
        c.task?.takeIf { it.isNotBlank() }?.let { task ->
            box.addView(line(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, px(1)).apply { topMargin = px(6); bottomMargin = px(6) })
            box.addView(LinearLayout(this).apply {
                isBaselineAligned = false
                addView(label(task, 12f).apply { tag = "about-task"; maxLines = 8; setTextIsSelectable(true) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                addView(label("×", 16f, col(R.color.t_muted)).apply {
                    tag = "about-task-del"; contentDescription = t("about.taskDel")
                    setPadding(px(10), 0, px(6), px(4)); setOnClickListener { tab.clearTask() }
                }.also { b -> widerTouch(b, 22, this) })
            }, LinearLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        box.addView(line(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, px(1)).apply { topMargin = px(6); bottomMargin = px(6) })
        val note = c.note
        box.addView(label(when { note == null -> t("about.old"); note.isEmpty() -> t("about.empty"); else -> note }, 12f, col(if (note.isNullOrEmpty()) R.color.t_muted else R.color.t_text)).apply {
            // Selectable, as the console is: a long press picks the text, and the system offers to copy it.
            tag = "about-note"; maxLines = 10; setTextIsSelectable(!note.isNullOrEmpty())
        }, LinearLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT))
        // A machine that keeps no notes: the button shows, off (the line above says why).
        box.addView(LinearLayout(this).apply {
            gravity = Gravity.END; setPadding(0, px(6), 0, 0)
            addView(label(t(if (note.isNullOrEmpty()) "about.add" else "about.edit"), 12f, col(R.color.t_text), bold = true).apply {
                tag = "about-edit"; gravity = Gravity.CENTER
                background = rounded(0, px(12), px(1), col(R.color.t_line)); setPadding(px(12), px(4), px(12), px(4))
                isEnabled = note != null; alpha = if (note != null) 1f else .4f
                setOnClickListener { editNote(tab, c) }
            }.also { b -> widerTouch(b, 16, this) })
        }, LinearLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    /** The person's note, edited in a sheet: only theirs — the task is not in the box. */
    private fun editNote(tab: Consoles.Tab, c: ConsoleInfo) {
        val (dialog, body) = sheet(t("about.notes", "n" to c.n))
        val input = android.widget.EditText(this).apply {
            tag = "about-text"; hint = t("about.hint"); setText(c.note.orEmpty()); setSelection(text.length)
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            minLines = 4; maxLines = 10; gravity = Gravity.TOP
            filters = arrayOf(android.text.InputFilter.LengthFilter(4000))
            setTextColor(col(R.color.t_text)); setHintTextColor(col(R.color.t_muted))
            background = rounded(col(R.color.t_panel), px(12), px(1), col(R.color.t_line))
            setPadding(px(14), px(12), px(14), px(12))
        }
        body.add(input, top = 8)
        body.add(pill(t("about.save"), filled = true) { dialog.dismiss(); tab.setNote(input.text.toString().trimEnd()) }.apply { tag = "about-save" }, top = 12)
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE or android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        dialog.show(); input.requestFocus()
    }

    /** What the active tab has to say when it is not simply open. */
    private fun renderNote() {
        val note = tabNote ?: return; val tab = active ?: return
        val text = when (tab.state) {
            Consoles.Tab.State.OPEN -> if (tab.checking) t("tab.checking") else null
            Consoles.Tab.State.CONNECTING -> t("tab.connecting")
            Consoles.Tab.State.LOCKED -> t("code.note")
            Consoles.Tab.State.LOST -> t("tab.lost")
            Consoles.Tab.State.EXITED -> if (tab.note == "no-console") t("tab.gone") else t("tab.exited")
            Consoles.Tab.State.FAILED -> tab.note.let { if (it != null && it in FINAL_REFUSALS) refusalText(it) else t("tab.failed", "why" to (it ?: "?")) }
        }
        note.visibility = if (text == null) View.GONE else View.VISIBLE
        note.text = text.orEmpty()
        note.setOnClickListener(when (tab.state) {
            Consoles.Tab.State.LOST, Consoles.Tab.State.FAILED -> View.OnClickListener { tab.retry() }
            Consoles.Tab.State.LOCKED -> View.OnClickListener { askCode(tab) }
            else -> null
        })
        // The machine asks for its code: the sheet comes up by itself, once per answer of the agent.
        if (tab.state == Consoles.Tab.State.LOCKED) {
            val asked = tab to tab.codeProblem
            if (codeSheet?.isShowing != true && codeAsked != asked) { codeAsked = asked; askCode(tab) }
        } else { codeAsked = null; codeSheet?.dismiss(); codeSheet = null }
    }

    private var codeSheet: android.app.Dialog? = null
    private var codeAsked: Pair<Consoles.Tab, String?>? = null

    /** The machine's code (`dotrino-terminal lock`, set on that machine): typed here, kept only in memory. */
    private fun askCode(tab: Consoles.Tab) {
        codeSheet?.dismiss()
        val (dialog, body) = sheet(t("code.title", "name" to tab.label))
        body.add(label(t("code.lead"), 14f, col(R.color.t_muted)), top = 4)
        when (tab.codeProblem) {
            "bad-code" -> body.add(label(t("code.wrong"), 14f, col(R.color.t_busy)).apply { tag = "code-why" }, top = 10)
            "wait" -> body.add(label(t("code.wait", "min" to maxOf(1, (tab.codeWaitMs + 59_999) / 60_000)), 14f, col(R.color.t_busy)).apply { tag = "code-why" }, top = 10)
        }
        val input = android.widget.EditText(this).apply {
            tag = "code-input"; hint = t("code.label")
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
            setTextColor(col(R.color.t_text)); setHintTextColor(col(R.color.t_muted))
            background = rounded(col(R.color.t_panel), px(12), px(1), col(R.color.t_line))
            setPadding(px(14), px(12), px(14), px(12))
        }
        body.add(input, top = 12)
        val go = { val v = input.text.toString(); if (v.isNotEmpty()) { dialog.dismiss(); tab.unlock(v) } }
        input.setOnEditorActionListener { _, _, _ -> go(); true }
        body.add(pill(t("code.ok"), filled = true) { go() }.apply { tag = "code-ok" }, top = 12)
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE or android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        codeSheet = dialog
        dialog.show(); input.requestFocus()
    }

    // ---------- writing here, sending at once ----------
    //
    // Over a slow connection every key travels to the machine and back before it shows. With the
    // writing line on (✎ in the extra row; remembered), what you type shows HERE at once and goes
    // to the machine whole, with Enter. The extra keys (arrows, Ctrl, Esc, Tab) still go straight.
    // Off, everything goes key by key, as full-screen programs (vim, htop) need.

    private var composeRow: View? = null
    private var composeInput: android.widget.EditText? = null
    private var composeKey: TextView? = null
    private val prefs by lazy { getSharedPreferences("terminal", Context.MODE_PRIVATE) }
    private var composing: Boolean
        get() = prefs.getBoolean("compose", false)
        set(v) { prefs.edit().putBoolean("compose", v).apply() }
    private fun ime() = getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager

    private fun composeBar(): View {
        val input = android.widget.EditText(this).apply {
            tag = "compose-input"; hint = t("compose.hint"); isSingleLine = true
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_SEND or android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI
            typeface = android.graphics.Typeface.MONOSPACE; setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 15f)
            setTextColor(col(R.color.t_text)); setHintTextColor(col(R.color.t_muted))
            background = rounded(col(R.color.t_bg), px(10), px(1), col(R.color.t_line))
            setPadding(px(12), px(9), px(12), px(9))
        }
        val send = {
            // The text and, a moment later, Enter on its own: in ONE write a program that detects
            // pasting (Claude Code) takes the Enter as a line break inside the paste, not as «send».
            val line = input.text.toString(); input.setText("")
            if (line.isEmpty()) active?.input("\r")
            else { active?.input(line); input.postDelayed({ active?.input("\r") }, 60) }
        }
        input.setOnEditorActionListener { _, _, _ -> send(); true }
        // Backspace on an empty line goes to the console: it is how you fix what is already there.
        input.setOnKeyListener { _, code, ev ->
            if (ev.action == android.view.KeyEvent.ACTION_DOWN && code == android.view.KeyEvent.KEYCODE_DEL && input.text.isEmpty()) { view?.key("backspace"); true }
            else if (ev.action == android.view.KeyEvent.ACTION_DOWN && code == android.view.KeyEvent.KEYCODE_ENTER) { send(); true }
            else false
        }
        // With Ctrl or Alt lit, the next character is a key for the console (Ctrl+C), not text.
        input.addTextChangedListener(object : android.text.TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(e: android.text.Editable) {
                val v = view ?: return
                if ((v.ctrl || v.alt) && e.isNotEmpty()) { val c = e.last().toString(); e.delete(e.length - 1, e.length); v.type(c) }
            }
        })
        // The writing line takes images too: from the keyboard (its clipboard, a GIF), pasted or dropped.
        input.setOnReceiveContentListener(arrayOf("image/*")) { _, payload ->
            val clip = payload.clip
            val uri = (0 until clip.itemCount).firstNotNullOfOrNull { clip.getItemAt(it).uri }
            // No picture in it: the line handles it as always (text). With one, `payload` is held
            // until the image is read: the keyboard's permission to read it lives with it.
            if (uri == null) payload else { attachImage(uri) { payload.hashCode() }; null }
        }
        composeInput = input
        val bar = LinearLayout(this).apply {
            tag = "compose-bar"; gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(col(R.color.t_panel)); setPadding(px(6), px(6), px(6), px(2))
            addView(input, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(label("⏎", 18f, col(R.color.t_on_accent), bold = true).apply {
                tag = "compose-send"; contentDescription = t("compose.send"); gravity = Gravity.CENTER
                background = rounded(col(R.color.t_accent), px(10)); setPadding(px(14), px(7), px(14), px(7))
                isClickable = true; setOnClickListener { send() }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = px(6) })
            visibility = if (composing) View.VISIBLE else View.GONE
        }
        composeRow = bar
        return bar
    }

    /** ✎: the writing line on or off. The one change of size here is asked for, and remembered. */
    private fun toggleCompose() {
        composing = !composing
        composeRow?.visibility = if (composing) View.VISIBLE else View.GONE
        composeKey?.background = rounded(col(if (composing) R.color.t_accent else R.color.t_panel2), px(8))
        composeKey?.setTextColor(col(if (composing) R.color.t_on_accent else R.color.t_text))
        if (composing) composeInput?.let { it.requestFocus(); ime().showSoftInput(it, 0) }
        else { composeInput?.setText(""); view?.showKeyboard() }
    }

    private var copyKey: android.widget.TextView? = null
    private var copyUnwrappedKey: android.widget.TextView? = null

    // ---------- An image for whatever runs in the console ----------
    //
    // From the «Image» key (the phone's picker), from the keyboard (its clipboard, a GIF) or from
    // «Paste» with a picture in the clipboard. It travels over the session to the machine, which
    // keeps it and answers where: that path is what gets typed.

    private fun pickImage() {
        val pick = if (android.os.Build.VERSION.SDK_INT >= 33) Intent(android.provider.MediaStore.ACTION_PICK_IMAGES)
        else Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE)
        try { @Suppress("DEPRECATION") startActivityForResult(pick, PICK_IMAGE) } catch (e: android.content.ActivityNotFoundException) {
            android.util.Log.w("terminal", "no app to pick an image: ${e.message}"); toast(t("image.fail"))
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == PICK_IMAGE && resultCode == RESULT_OK) data?.data?.let { attachImage(it) }
    }

    /** [done]: the image has been read (or will not be); whoever lent it can take it back. */
    private fun attachImage(uri: Uri, done: () -> Unit = {}) {
        val tab = active
        if (tab == null || tab.state != Consoles.Tab.State.OPEN) { toast(t("image.noConsole")); done(); return }
        if (tab.sendingImage) { toast(t("image.busy")); done(); return }
        toast(t("image.sending"))
        scope.launch {
            val bytes = try {
                kotlinx.coroutines.withContext(Dispatchers.IO) { Images.prepare(contentResolver, uri) }
            } catch (e: Exception) {
                android.util.Log.w("terminal", "could not read the image: ${e.message}")
                toast(t("image.not")); null
            } finally { done() }
            if (bytes == null) return@launch
            tab.onImage = { path, problem ->
                if (path != null) {
                    val typed = Images.typedPath(path) + " "
                    // As a paste, and straight to the console even with the writing line on: a
                    // program that asked for bracketed paste (Claude Code) takes a PASTED path as a
                    // file («[Image #1]»); typed, it stays a path.
                    if (active === tab && view != null) view!!.paste(typed)
                    else tab.input(if (tab.terminal.bracketedPaste) "\u001b[200~$typed\u001b[201~" else typed)
                    toast(t("image.sent"))
                } else toast(t(when (problem) { "timeout" -> "image.old"; "too-big" -> "image.big"; "not-image" -> "image.not"; "lost" -> "image.lost"; NEEDS_DIRECT -> "err.needsDirect"; else -> "image.fail" }))
            }
            if (!tab.sendImage(bytes)) { toast(t("image.noConsole")); return@launch }
            // A machine with an older terminal never answers: after a while without a piece
            // acknowledged, it is said instead of waiting forever.
            var seen = tab.imageProgress
            while (tab.sendingImage) {
                kotlinx.coroutines.delay(20_000)
                if (!tab.sendingImage) break
                if (tab.imageProgress == seen) { tab.imageStalled(); break }
                seen = tab.imageProgress
            }
        }
    }

    // ---------- A link or a path shown in the console ----------
    //
    // A tap on it gives the choice (src/links.js, the same rule as the PWA). A link opens here; a
    // path is of the MACHINE, not of this phone: it is brought over the session (fetch), kept in
    // the cache and handed to the app the user picks.

    private fun linkMenu(link: Links.Link, x: Float, y: Float) {
        val tv = view ?: return
        val file = try { Links.asPath(link) } catch (e: IllegalArgumentException) {
            android.util.Log.w("terminal", "a file:// link that does not decode: ${e.message}"); toast(t("file.fail")); return
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; tag = "link-menu"
            background = rounded(col(R.color.t_panel2), px(12), px(1), col(R.color.t_line))
            setPadding(0, px(4), 0, px(4))
        }
        val pop = android.widget.PopupWindow(box, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, true).apply {
            isOutsideTouchable = true; elevation = px(8).toFloat()
            setBackgroundDrawable(android.graphics.drawable.ColorDrawable(0))
        }
        box.addView(label(shortTitle(link.text, 40), 12f, col(R.color.t_muted)).apply { setPadding(px(18), px(8), px(18), px(4)) })
        fun item(tag: String, text: String, action: () -> Unit) = box.addView(label(text, 15f).apply {
            this.tag = tag; minWidth = px(180)
            setPadding(px(18), px(12), px(18), px(12))
            isClickable = true; setOnClickListener { pop.dismiss(); action() }
        })
        if (file == null) {
            item("link-open", t("link.openUrl")) { openUrl(link.target) }
            item("link-copy", t("link.copyUrl")) { copyText(link.target) }
        } else {
            item("link-open", t("link.open")) { openFile(file, share = false) }
            item("link-share", t("link.share")) { openFile(file, share = true) }
            item("link-copy", t("link.copyPath")) { copyText(file) }
        }
        val at = IntArray(2); tv.getLocationInWindow(at)
        pop.showAtLocation(tv, Gravity.TOP or Gravity.START, at[0] + x.toInt(), at[1] + y.toInt())
    }

    private fun copyText(text: String) {
        (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("terminal", text))
        toast(t("link.copied"))
    }

    private fun openUrl(url: String) {
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (e: android.content.ActivityNotFoundException) {
            android.util.Log.w("terminal", "no app opens $url: ${e.message}"); toast(t("link.noApp"))
        }
    }

    /** Brings [path] from the machine and opens it with the app the user picks ([share]: sends it to one). */
    private fun openFile(path: String, share: Boolean) {
        val tab = active
        if (tab == null || tab.state != Consoles.Tab.State.OPEN) { toast(t("file.noConsole")); return }
        if (tab.fetching || tab.sendingImage) { toast(t("file.busy")); return }
        tab.onFetch = { f, problem ->
            if (f != null) scope.launch { handOver(f, share) }
            else toast(t(when (problem) {
                "timeout" -> "file.old"; "no-file", "not-file" -> "file.none"; "is-dir" -> "file.dir"; "too-big" -> "file.big"
                "no-read" -> "file.noread"; "no-cwd" -> "file.nocwd"; "changed" -> "file.changed"; "lost" -> "file.lost"; NEEDS_DIRECT -> "err.needsDirect"
                else -> "file.fail"
            }))
        }
        if (!tab.fetchFile(path)) { toast(t("file.noConsole")); return }
        toast(t("file.fetching"))
        // A machine with an older terminal never answers: after a while without a piece, it is said.
        scope.launch {
            var seen = tab.fetchProgress
            while (tab.fetching) {
                kotlinx.coroutines.delay(20_000)
                if (!tab.fetching) break
                if (tab.fetchProgress == seen) { tab.fetchStalled(); break }
                seen = tab.fetchProgress
            }
        }
    }

    private suspend fun handOver(f: Fetched, share: Boolean) {
        val uri = try {
            kotlinx.coroutines.withContext(Dispatchers.IO) { FetchedFiles.save(this@MainActivity, f) }
        } catch (e: Exception) {
            android.util.Log.w("terminal", "could not keep the fetched file: ${e.message}"); toast(t("file.fail")); return
        }
        val type = Links.mimeOf(f.name)
        val intent = if (share) Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
        else Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri(f.name, uri)
        val chooser = Intent.createChooser(intent, t(if (share) "link.shareWith" else "link.openWith"))
        try { startActivity(chooser) } catch (e: android.content.ActivityNotFoundException) {
            android.util.Log.w("terminal", "no app takes ${f.name}: ${e.message}"); toast(t("link.noApp"))
        }
    }

    private fun extraKeys(): View {
        modKeys.clear()
        val row = LinearLayout(this).apply { setPadding(px(4), px(4), px(4), px(4)) }
        composeKey = label("✎", 14f, col(if (composing) R.color.t_on_accent else R.color.t_text), bold = true).apply {
            tag = "key-compose"; contentDescription = t("compose.toggle"); gravity = Gravity.CENTER; minWidth = px(44)
            setPadding(px(10), px(9), px(10), px(9))
            background = rounded(col(if (composing) R.color.t_accent else R.color.t_panel2), px(8))
            isClickable = true; setOnClickListener { toggleCompose() }
        }
        row.addView(composeKey, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = px(4) })
        // Copy and paste live here, not in a menu: selecting text opens nothing (owner, 2026-10-09).
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        fun clipKey(name: String, text: String, action: () -> Unit) = label(text, 14f, bold = true).apply {
            tag = "key-$name"; gravity = Gravity.CENTER; minWidth = px(44)
            setPadding(px(10), px(9), px(10), px(9))
            background = rounded(col(R.color.t_panel2), px(8))
            isClickable = true; setOnClickListener { action() }
        }.also { row.addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = px(4) }) }
        copyKey = clipKey("copy", t("key.copy")) {
            val v = view ?: return@clipKey
            if (!v.hasSelection) return@clipKey
            clipboard.setPrimaryClip(ClipData.newPlainText("terminal", v.selectedText()))
            v.clearSelection(); toast(t("key.copied"))
        }
        // Without the breaks a program put in to fit the width (a long link from Claude Code).
        copyUnwrappedKey = clipKey("copy-unwrapped", t("key.copyUnwrapped")) {
            val v = view ?: return@clipKey
            if (!v.hasSelection) return@clipKey
            clipboard.setPrimaryClip(ClipData.newPlainText("terminal", com.dotrino.terminal.term.Unwrap.unwrap(v.selectedText())))
            v.clearSelection(); toast(t("key.copied"))
        }
        clipKey("paste", t("key.paste")) {
            // An image in the clipboard goes to the machine; anything else is pasted as text.
            val clip = clipboard.primaryClip
            val picture = clip?.takeIf { it.description.hasMimeType("image/*") }?.getItemAt(0)?.uri
            if (picture != null) { attachImage(picture); return@clipKey }
            val text = clip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
            if (text.isEmpty()) return@clipKey
            if (composing && composeInput != null) composeInput!!.append(text) else view?.paste(text)
        }
        clipKey("image", t("key.image")) { pickImage() }.contentDescription = t("image.pick")
        renderCopyKey()
        for (k in EXTRA_KEYS) {
            val key = label(KEY_LABELS[k] ?: when (k) { "shift" -> t("key.shift"); "ctrl" -> t("key.ctrl"); "alt" -> t("key.alt"); else -> k }, 14f, bold = true).apply {
                tag = "key-$k"; gravity = Gravity.CENTER; minWidth = px(44)
                setPadding(px(10), px(9), px(10), px(9))
                background = rounded(col(R.color.t_panel2), px(8))
                isClickable = true
                setOnClickListener {
                    val v = view ?: return@setOnClickListener
                    when (k) {
                        "shift" -> { v.shift = !v.shift; renderModifiers() }
                        "ctrl" -> { v.ctrl = !v.ctrl; renderModifiers() }
                        "alt" -> { v.alt = !v.alt; renderModifiers() }
                        in KEY_LABELS.keys -> v.key(k)
                        // A character key (- / | ~) with the writing line on goes INTO the line, like
                        // any letter (owner, 2026-10-07); off, straight to the console.
                        else -> if (composing && composeInput != null) composeInput!!.append(k) else v.type(k)
                    }
                }
            }
            if (k == "shift" || k == "ctrl" || k == "alt") modKeys[k] = key
            row.addView(key, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = px(4) })
        }
        return HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; setBackgroundColor(col(R.color.t_panel)); addView(row) }
    }

    /** Shift, Ctrl and Alt stay lit until the next key uses them. */
    private fun renderModifiers() {
        val v = view ?: return
        modKeys["shift"]?.background = rounded(col(if (v.shift) R.color.t_accent else R.color.t_panel2), px(8))
        modKeys["ctrl"]?.background = rounded(col(if (v.ctrl) R.color.t_accent else R.color.t_panel2), px(8))
        modKeys["alt"]?.background = rounded(col(if (v.alt) R.color.t_accent else R.color.t_panel2), px(8))
    }

    /** «Copy» is there always; it is dim, and does nothing, until some text is selected. */
    private fun renderCopyKey() {
        val on = view?.hasSelection == true
        copyKey?.isEnabled = on
        copyKey?.alpha = if (on) 1f else 0.4f
        copyKey?.background = rounded(col(if (on) R.color.t_accent else R.color.t_panel2), px(8))
        copyKey?.setTextColor(col(if (on) R.color.t_on_accent else R.color.t_text))
        copyUnwrappedKey?.isEnabled = on
        copyUnwrappedKey?.alpha = if (on) 1f else 0.4f
    }
}
