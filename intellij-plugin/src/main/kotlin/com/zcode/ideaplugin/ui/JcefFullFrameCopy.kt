package com.zcode.ideaplugin.ui

import java.awt.Component
import java.awt.Container
import java.lang.reflect.Field
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Optional
import java.util.concurrent.ConcurrentHashMap

/**
 * 远端 JCEF 整帧拷贝（forceRepaint 的根治半边）。
 *
 * 背景（PyCharm 2026.2 / JCEF 144，读平台字节码核实）：这代 IDE 的 JCEF 跑在 cef_server.exe，
 * 帧经共享内存送进 IDE 进程，由 JBCefNativeOsrHandler 接收：
 *   - onPaintWithSharedMem：myCurrentFrame = 最新一帧，myContentOutdated = true，invokeLater 标脏整块组件；
 *   - paint：只在 myContentOutdated 时 drawVolatileImage，且只拷「此刻 myCurrentFrame」的脏矩形。
 * EDT 慢于出帧时中间帧被合并，它们的脏区不会再拷，Swing 侧的图就此留下旧像素（视图切换、
 * 弹窗开合后的残帧）。尺寸抖动只是逼 CEF 重出一帧整帧，这一帧同样可能被合并。
 *
 * 共享内存帧本身始终是完整整帧（像素 + 脏矩形表），所以在 Swing 侧把当前帧的脏矩形表改写成
 * 「整帧」、标脏后重画，平台就把整帧拷进来。只在远端 handler 上生效（类里有 myCurrentFrame
 * 字段）；其他形态（进程内 JBCefOsrHandler）[create] 返回 null，调用方退回尺寸抖动。
 *
 * 类签名零 JCEF 引用：帧类型 com.jetbrains.cef.SharedMemory$WithRaster 只在远端 JCEF 的 jar 里，
 * 编译面没有，一律按字段 / 方法名反射。形态不符一律返回 null / false；反射与本地调用本身
 * 抛出的异常照常上抛，由调用方记日志并停用。
 */
internal class JcefFullFrameCopy private constructor(
    /** 真正持有 handler 的 OSR 组件（JBCefOsrComponent），重画画的是它 */
    private val component: Component,
    private val handler: Any,
    private val currentFrame: Field,
    private val contentOutdated: Field,
) {
    /**
     * 把当前帧按整帧重拷一次。没有帧可拷返回 false。
     * 反射调用里抛出的异常剥掉 InvocationTargetException 外壳原样上抛，调用方按真实异常记日志。
     */
    fun attempt(): Boolean {
        val frame = currentFrame.get(handler) ?: return false
        try {
            if (!widenToFullFrame(frame)) return false
            contentOutdated.setBoolean(handler, true)
        } catch (e: InvocationTargetException) {
            throw e.targetException ?: e
        }
        component.repaint()
        return true
    }

    private class FrameApi(
        val lock: Method,
        val unlock: Method,
        val width: Method,
        val height: Method,
        val setDirtyRectsCount: Method,
        val wrapRects: Method,
    )

    companion object {
        private val frameApis = ConcurrentHashMap<Class<*>, Optional<FrameApi>>()

        /**
         * 找到 OSR 组件与它的 handler 并建拷贝器。[component] 传 JBCefBrowser.component 即可：
         * 它是外壳面板，真正持有 handler 的 JBCefOsrComponent 在子树里，这里往里找。
         * 形态不符返回 null，并把差在哪一步告诉 [onSkip]。
         */
        fun create(component: Component?, onSkip: (String) -> Unit = {}): JcefFullFrameCopy? {
            if (component == null) {
                onSkip("no component")
                return null
            }
            val host = findRenderHost(component)
            if (host == null) {
                onSkip("no OSR component under ${component.javaClass.name}")
                return null
            }
            val handler = field(host.javaClass, "myRenderHandler")?.get(host)
            if (handler == null) {
                onSkip("OSR component has no render handler")
                return null
            }
            val frame = field(handler.javaClass, "myCurrentFrame")
            if (frame == null) {
                onSkip("${handler.javaClass.name} keeps no shared-memory frame")
                return null
            }
            val outdated = field(handler.javaClass, "myContentOutdated")
            if (outdated == null) {
                onSkip("${handler.javaClass.name} has no content-outdated flag")
                return null
            }
            return JcefFullFrameCopy(host, handler, frame, outdated)
        }

        /** 先看自己，再看子孙：持有 myRenderHandler 字段的那个就是 */
        private fun findRenderHost(component: Component): Component? {
            if (field(component.javaClass, "myRenderHandler") != null) return component
            if (component is Container) {
                for (child in component.components) {
                    val found = findRenderHost(child)
                    if (found != null) return found
                }
            }
            return null
        }

        /**
         * 把一帧的脏矩形表改写成单条 (0, 0, w, h)。表跟像素在同一块共享内存里、小端 int 四元组。
         * 在帧对象的监视器里再加共享互斥量：平台拷贝时先拿的也是这两把，服务端写帧走同一把互斥量。
         */
        internal fun widenToFullFrame(frame: Any): Boolean {
            val api = frameApi(frame.javaClass) ?: return false
            return synchronized(frame) {
                api.lock.invoke(frame)
                try {
                    val w = api.width.invoke(frame) as Int
                    val h = api.height.invoke(frame) as Int
                    if (w <= 0 || h <= 0) {
                        false
                    } else {
                        api.setDirtyRectsCount.invoke(frame, 1)
                        val rects = api.wrapRects.invoke(frame) as ByteBuffer
                        rects.order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().put(intArrayOf(0, 0, w, h))
                        true
                    }
                } finally {
                    api.unlock.invoke(frame)
                }
            }
        }

        private fun frameApi(cls: Class<*>): FrameApi? =
            frameApis.computeIfAbsent(cls) { Optional.ofNullable(createFrameApi(it)) }.orElse(null)

        /** 帧对象的公开方法面（照 SharedMemory$WithRaster）；缺任何一个或签名不符即视为非帧 */
        private fun createFrameApi(cls: Class<*>): FrameApi? = try {
            val wrapRects = cls.getMethod("wrapRects")
            if (wrapRects.returnType != ByteBuffer::class.java) {
                null
            } else {
                val int = Int::class.javaPrimitiveType
                FrameApi(
                    lock = cls.getMethod("lock"),
                    unlock = cls.getMethod("unlock"),
                    width = cls.getMethod("getWidth"),
                    height = cls.getMethod("getHeight"),
                    setDirtyRectsCount = cls.getMethod("setDirtyRectsCount", int),
                    wrapRects = wrapRects,
                )
            }
        } catch (_: NoSuchMethodException) {
            null
        } catch (_: SecurityException) {
            null
        }

        /** 按名找字段（沿继承链），找到即可写；拿不到访问权限视为没有 */
        private fun field(cls: Class<*>, name: String): Field? {
            var c: Class<*>? = cls
            while (c != null) {
                val owner = c
                val f = runCatching { owner.getDeclaredField(name) }.getOrNull()
                if (f != null) {
                    return if (runCatching { f.isAccessible = true }.isSuccess) f else null
                }
                c = owner.superclass
            }
            return null
        }
    }
}
