package com.zcode.ideaplugin.ui

import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.openapi.ui.Messages
import com.intellij.ui.components.JBLabel
import java.awt.BorderLayout
import javax.swing.Action
import javax.swing.JComponent
import javax.swing.JPanel

/**
 * 关闭标签二次确认（DialogWrapper 自建版，替代平台 Messages.showYesNoDialog）：
 * 平台静态弹窗恒居中于屏幕，离标签行太远（用户反馈 2026-11-10）。
 * 定位（2026-12-13 重做）：固定锚定标签行右下——锚组件取选中标签内容组件（顶边即
 * 标签行下缘），右对齐内缩、下探少许；同一条「关闭其他标签页」链每个确认框停在同一
 * 位置。曾按鼠标当前位置就近弹出（2026-11-10），但右键菜单项位置随机显偏，且链式
 * 确认时上一弹窗「是(Y)」按钮的停留位置被当成新锚点，每关一个向右下累计漂移约
 * 270×168px（真机实锤 2026-12-13），故弃用。锚组件不可见（工具窗异常收起等）时
 * 静默回退平台默认定位（父窗口居中）。
 * 按钮文案沿用平台本地化 是(Y)/否(N)（Messages.getYesButton/getNoButton），图标沿用
 * 问号，观感与原 Messages 弹窗一致；Esc=否、Enter=是（默认 OK 聚焦不变）。
 */
class CloseTabConfirmDialog(
    project: Project,
    private val messageText: String,
    dialogTitle: String,
    anchorComponent: JComponent?,
) : DialogWrapper(project, true) {

    init {
        title = dialogTitle
        init()
        okAction.putValue(Action.NAME, Messages.getYesButton())
        cancelAction.putValue(Action.NAME, Messages.getNoButton())
        // 初始位置必须走 DialogWrapper.setLocation（置 myUserLocationSet/myUserBounds）：
        // 平台 peer.show() 的取位链 = DimensionServiceKey 存档 → getInitialLocation()（读
        // myUserLocationSet）→ 兜底 setLocationRelativeTo(owner) 居中；本对话框无 dimension
        // key，直接 window.setLocation 不置标志会被平台居中覆盖（真机实锤 2026-11-10）。
        // 偏移量 = 右对齐内缩 16px / 锚组件顶边（标签行下缘）下探 12px；x 以锚组件所在
        // 屏幕左缘 +8 兜底（超窄工具窗不弹到屏外），右/下越界由平台 autoAdjustable
        // fitToScreen 自动收回（2026-11-10 实锤）
        if (anchorComponent?.isShowing == true) {
            try {
                val origin = anchorComponent.locationOnScreen
                val screen = anchorComponent.graphicsConfiguration?.bounds
                val x = origin.x + anchorComponent.width - rootPane.preferredSize.width - 16
                setLocation(
                    if (screen != null) maxOf(x, screen.x + 8) else x,
                    origin.y + 12,
                )
            } catch (_: Throwable) {
                // 组件落位时序异常时回退平台默认定位
            }
        }
    }

    /** 问号图标 + 纯文本（对齐原 Messages.showYesNoDialog 观感）*/
    override fun createCenterPanel(): JComponent = JPanel(BorderLayout()).apply {
        add(JBLabel(Messages.getQuestionIcon()), BorderLayout.WEST)
        add(JBLabel(messageText), BorderLayout.CENTER)
    }
}
