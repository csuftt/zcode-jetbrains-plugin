package com.zcode.ideaplugin.ui

import com.zcode.ideaplugin.protocol.ZCodeProtocolException
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * getSettings/messages 冷会话自愈失败的收尾决策测试。
 *
 * 2026-11-13 PyCharm 冷启动窗口案例：12:32 重启 PyCharm → 新 app-server ready 后
 * 启动恢复 775 条重会话，服务端冷启动载入约 100s；getSettings 先撞 -32004（冷会话），
 * 自愈 resume 超时 15s、重读超时 10s，e2 只 log 不重试（自愈链断头），最终外层
 * -32004 原样抛前端被一刀切套上「会话槽位已满：重启 IDE 释放槽位」——而新进程槽位
 * 是空的，指引自相矛盾。
 *
 * issue#57（2026-11-30）补充形态：冷恢复耗时超过 resume 15s 超时（reporter 的
 * 6951 条会话 CLI 日志实测 19s），自愈链里 resume 先超时（被 resumeSessionDeduped
 * 吞掉不阻断调用方），dedup 等待约 12s 后的重读撞还在载入中的会话再抛 -32004——
 * 此前该形态 retryBusy=false 一次重试都不排，服务端 ready 后插件也不再补读，
 * 横幅挂着直到用户手动切走切回。
 *
 * 决策两维独立：
 * - retryBusy：e2 是真超时（忙窗口排队）或 -32004 形态且水位未满（载入未完成
 *   而非永久错误）→ 调度重试待就绪补推；水位已满的 -32004 是真槽满（LRU 会把
 *   刚 resume 的会话踢掉，缺陷BA），重试无意义不排；
 * - coldBoot：驻留账本水位 < 上限 → 服务端不可能因占满拒绝会话，外层 -32004
 *   必为冷启动载入问题，下发 reason=coldBoot 让前端走「载入中」文案而非「重启 IDE」。
 */
class SettingsFallbackAfterColdResumeTest {

    private fun timeoutEx() = ZCodeProtocolException("请求超时: session/read (10000ms)")

    private fun inactiveEx() = ZCodeProtocolException("[-32004] Session is not active: sess_f210e9fc")

    @Test
    fun `冷启动窗口的超时自愈失败要调度busy-retry并归类coldBoot`() {
        // 案例主场景：刚重启（账本水位 0~3），重读撞忙窗口超时
        val fb = ZCodeToolWindowPanel.settingsFallbackAfterColdResume(timeoutEx(), activeCount = 3)
        assertTrue(fb.retryBusy, "e2 超时应调度 busy-retry（此前只 log，自愈链断头）")
        assertTrue(fb.coldBoot, "水位未满时 -32004 是冷启动载入问题，非槽位满")
    }

    @Test
    fun `冷启动窗口的-32004二次失败同样调度自愈`() {
        // issue#57 主场景：resume 先超时被吞，重读撞冷载中的会话抛 -32004——
        // 载入未完成而非永久错误，必须排重试（此前一次都不排，只能手动切走切回）
        val fb = ZCodeToolWindowPanel.settingsFallbackAfterColdResume(inactiveEx(), activeCount = 0)
        assertTrue(fb.retryBusy, "水位未满时 -32004 二次失败 = 载入未完成，应调度冷启动自愈")
        assertTrue(fb.coldBoot)
    }

    @Test
    fun `水位已达上限的超时不归类coldBoot但仍调度重试`() {
        // 真槽位满 + 忙窗口：重试照调（超时是独立维度），文案回归旧槽位指引
        val fb = ZCodeToolWindowPanel.settingsFallbackAfterColdResume(timeoutEx(), activeCount = 16)
        assertTrue(fb.retryBusy)
        assertFalse(fb.coldBoot, "水位达上限时不得否认槽位满，旧文案兜底成立")
    }

    @Test
    fun `水位已达上限的-32004不调度重试`() {
        // 真槽满（缺陷BA）：LRU 会把刚 resume 的会话踢掉，重试无意义
        val fb = ZCodeToolWindowPanel.settingsFallbackAfterColdResume(inactiveEx(), activeCount = 16)
        assertFalse(fb.retryBusy, "水位已满的 -32004 是真槽满，重试必被 LRU 再踢")
        assertFalse(fb.coldBoot)
    }

    @Test
    fun `非超时非冷会话的自愈失败不调度重试`() {
        // 意外错误（协议异常等）——重试无意义，只按水位归类
        val fb = ZCodeToolWindowPanel.settingsFallbackAfterColdResume(
            ZCodeProtocolException("[-32603] Internal error"), activeCount = 0,
        )
        assertFalse(fb.retryBusy, "既非超时也非 -32004 形态不调度重试")
        assertTrue(fb.coldBoot, "水位未满仍归类冷启动（外层 -32004 正则另有兜底）")
    }

    @Test
    fun `coldBoot判定以水位阈值16为界`() {
        // 15 < 16 → coldBoot；16 ≥ 16 → 非 coldBoot（边界即 highWater 本身）
        assertTrue(ZCodeToolWindowPanel.settingsFallbackAfterColdResume(inactiveEx(), activeCount = 15).coldBoot)
        assertFalse(ZCodeToolWindowPanel.settingsFallbackAfterColdResume(inactiveEx(), activeCount = 16).coldBoot)
        // 显式阈值可覆盖（服务端上限语义变化时同步）
        assertFalse(ZCodeToolWindowPanel.settingsFallbackAfterColdResume(inactiveEx(), activeCount = 16, highWater = 16).coldBoot)
        assertTrue(ZCodeToolWindowPanel.settingsFallbackAfterColdResume(inactiveEx(), activeCount = 16, highWater = 20).coldBoot)
    }
}
