package com.zcode.ideaplugin.ui

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 标签运行/完成标记纯函数单测（不依赖 Project）：
 * 主回合结束后后台子代理仍在跑时标签保持 ● 不熄（子代理收尾才补 ✔）。
 */
class ZCodeTabRunningMarkTest {

    @Test
    fun `streaming or subagent running shows dot`() {
        assertEquals("会话1 ●", ZCodeToolWindowPanel.tabDisplayText("会话1", streaming = true, subagentRunning = false, turnFinished = false))
        // 主回合结束但子代理仍在跑：仍亮 ●（压过回合结束标记）
        assertEquals("会话1 ●", ZCodeToolWindowPanel.tabDisplayText("会话1", streaming = false, subagentRunning = true, turnFinished = true))
    }

    @Test
    fun `turn finished mark only when neither running`() {
        assertEquals("会话1 ✔", ZCodeToolWindowPanel.tabDisplayText("会话1", streaming = false, subagentRunning = false, turnFinished = true))
        assertEquals("会话1", ZCodeToolWindowPanel.tabDisplayText("会话1", streaming = false, subagentRunning = false, turnFinished = false))
    }

    @Test
    fun `turn end does not light finished mark while subagent still running or tab selected`() {
        assertFalse(ZCodeToolWindowPanel.tabTurnFinishedAfterEnd(selected = false, subagentRunning = true))
        assertFalse(ZCodeToolWindowPanel.tabTurnFinishedAfterEnd(selected = true, subagentRunning = false))
        assertTrue(ZCodeToolWindowPanel.tabTurnFinishedAfterEnd(selected = false, subagentRunning = false))
    }
}