package com.zcode.ideaplugin.ui

import java.awt.Component
import java.nio.ByteBuffer
import java.nio.ByteOrder
import javax.swing.JPanel
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 远端 JCEF 整帧拷贝（forceRepaint 的根治半边）。
 *
 * 测试环境没有远端 JCEF 的 SharedMemory$WithRaster，用同名公开方法面的假帧顶替：拷贝器只按
 * 方法名 / 字段名反射，这里验的就是那层契约——脏矩形表改写成单条整帧（小端 x,y,w,h）、
 * 标脏、重画、锁成对，以及形态不符时一律 no-op 并说明差在哪。
 */
class JcefFullFrameCopyTest {

    /** 照 SharedMemory$WithRaster 的公开方法面 */
    private open class FakeFrame(
        private val width: Int,
        private val height: Int,
        private val rects: ByteBuffer,
    ) {
        var count = 0
        var locks = 0
        var unlocks = 0

        fun lock() {
            locks++
        }

        fun unlock() {
            unlocks++
        }

        fun getWidth(): Int = width

        fun getHeight(): Int = height

        fun setDirtyRectsCount(next: Int) {
            count = next
        }

        open fun wrapRects(): ByteBuffer = rects
    }

    private class ThrowingFrame(width: Int, height: Int) : FakeFrame(width, height, ByteBuffer.allocateDirect(64)) {
        override fun wrapRects(): ByteBuffer = throw IllegalStateException("shared memory gone")
    }

    /** 照 JBCefNativeOsrHandler 的私有字段名 */
    private class RemoteHandler(@Suppress("unused") val myCurrentFrame: Any?) {
        var myContentOutdated = false
    }

    /** 进程内 JBCefOsrHandler 形态：没有当前帧字段 */
    private class InProcessHandler(@Suppress("unused") val myContentOutdated: Boolean = false)

    /** 照 JBCefOsrComponent 的私有字段名；重画次数自己记，不惊动 Swing */
    private class FakeOsrComponent(@Suppress("unused") val myRenderHandler: Any?) : Component() {
        var repaints = 0

        override fun repaint() {
            repaints++
        }
    }

    private fun frame(width: Int = 1200, height: Int = 800): Pair<FakeFrame, ByteBuffer> {
        val rects = ByteBuffer.allocateDirect(64)
        return FakeFrame(width, height, rects) to rects
    }

    private fun tableOf(rects: ByteBuffer): IntArray {
        val out = IntArray(4)
        rects.order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().get(out)
        return out
    }

    private fun skipReasonOf(component: Component?): String? {
        var reason: String? = null
        val copy = JcefFullFrameCopy.create(component) { reason = it }
        return if (copy == null) reason ?: "<no reason reported>" else null
    }

    @Test
    fun `attempt 把当前帧改写成单条整帧并标脏重画`() {
        val (f, rects) = frame()
        f.count = 3
        val handler = RemoteHandler(f)
        val host = FakeOsrComponent(handler)

        val copy = JcefFullFrameCopy.create(host)

        assertNotNull(copy)
        assertTrue(copy.attempt())
        assertEquals(1, f.count)
        assertContentEquals(intArrayOf(0, 0, 1200, 800), tableOf(rects))
        assertTrue(handler.myContentOutdated)
        assertEquals(1, host.repaints)
        // 共享互斥量成对：拿得到也要放得掉
        assertEquals(1, f.locks)
        assertEquals(1, f.unlocks)
    }

    @Test
    fun `脏矩形表原本为空也写得进去`() {
        val (f, rects) = frame(300, 200)
        val host = FakeOsrComponent(RemoteHandler(f))

        val copy = JcefFullFrameCopy.create(host)

        assertTrue(copy!!.attempt())
        assertEquals(1, f.count)
        assertContentEquals(intArrayOf(0, 0, 300, 200), tableOf(rects))
        assertEquals(1, host.repaints)
    }

    @Test
    fun `还没有帧可拷时不标脏不重画`() {
        val handler = RemoteHandler(null)
        val host = FakeOsrComponent(handler)
        val copy = JcefFullFrameCopy.create(host)

        assertFalse(copy!!.attempt())
        assertFalse(handler.myContentOutdated)
        assertEquals(0, host.repaints)
    }

    @Test
    fun `零尺寸帧不写表，锁照放`() {
        val (f, _) = frame(0, 800)
        f.count = 3
        val handler = RemoteHandler(f)
        val host = FakeOsrComponent(handler)
        val copy = JcefFullFrameCopy.create(host)

        assertFalse(copy!!.attempt())
        assertEquals(3, f.count)
        assertFalse(handler.myContentOutdated)
        assertEquals(0, host.repaints)
        assertEquals(f.locks, f.unlocks)
    }

    @Test
    fun `当前帧不是共享内存帧形态时 no-op`() {
        val handler = RemoteHandler("not a frame")
        val host = FakeOsrComponent(handler)
        val copy = JcefFullFrameCopy.create(host)

        assertFalse(copy!!.attempt())
        assertFalse(handler.myContentOutdated)
        assertEquals(0, host.repaints)
    }

    @Test
    fun `写表途中抛出时异常上抛且锁已放，不标脏不重画`() {
        val f = ThrowingFrame(1200, 800)
        val handler = RemoteHandler(f)
        val host = FakeOsrComponent(handler)
        val copy = JcefFullFrameCopy.create(host)

        assertFailsWith<IllegalStateException> { copy!!.attempt() }
        assertEquals(1, f.locks)
        assertEquals(1, f.unlocks)
        assertFalse(handler.myContentOutdated)
        assertEquals(0, host.repaints)
    }

    @Test
    fun `JBCefBrowser 的外壳面板里找到真正的 OSR 组件，重画的是它不是外壳`() {
        val (f, rects) = frame()
        val host = FakeOsrComponent(RemoteHandler(f))
        val shell = JPanel().apply { add(JPanel().apply { add(host) }) }

        val copy = JcefFullFrameCopy.create(shell)

        assertNotNull(copy)
        assertTrue(copy.attempt())
        assertContentEquals(intArrayOf(0, 0, 1200, 800), tableOf(rects))
        assertEquals(1, host.repaints)
    }

    @Test
    fun `形态不符时返回 null 并说明差在哪一步`() {
        assertTrue(skipReasonOf(null)!!.startsWith("no component"))
        val emptyShell = JPanel()
        assertEquals("no OSR component under ${emptyShell.javaClass.name}", skipReasonOf(emptyShell))
        assertEquals("OSR component has no render handler", skipReasonOf(FakeOsrComponent(null)))
        val inProcess = InProcessHandler()
        assertEquals("${inProcess.javaClass.name} keeps no shared-memory frame", skipReasonOf(FakeOsrComponent(inProcess)))
        // 差在哪一步也只认子树：外壳自己没有 handler 字段不算数
        assertNull(JcefFullFrameCopy.create(JPanel()))
    }
}
