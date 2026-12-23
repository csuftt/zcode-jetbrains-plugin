package com.zcode.ideaplugin.htmlpreview

import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.extensions.PluginId

/**
 * HTML 渲染预览功能开关与原插件检测。
 *
 * - 开关全局（应用级 PropertiesComponent，机器级功能非项目级），默认开启；打开或
 *   重新打开 HTML 文件后生效（编辑器 Provider 打开文件时读取），重启 IDE 保留；
 * - 原 HTML Render 插件检测：ID 固定为 com.jiweidada.htmlrender，走平台
 *   PluginManagerCore 安装/启用态查询（2023.3 已存在的稳定 API，兼容 233~263）。
 *   检测只用于设置页「重复入口」提示，用户自行管理原插件，不自动启停它。
 */
object HtmlPreviewFeature {

    private val log = Logger.getInstance(HtmlPreviewFeature::class.java)

    /** 应用级 PropertiesComponent 键（默认开启，仅显式关闭时存 false）*/
    private const val KEY_ENABLED = "zcode.htmlpreview.enabled"

    /** 本机原 HTML Render 1.0.3 插件 ID */
    const val ORIGINAL_HTML_RENDER_PLUGIN_ID = "com.jiweidada.htmlrender"

    /** 全局 HTML 渲染预览开关是否开启（默认 true）*/
    @JvmStatic
    fun isEnabled(): Boolean =
        PropertiesComponent.getInstance().getBoolean(KEY_ENABLED, true)

    /** 写入全局开关；显式三参保持与默认 true 语义一致 */
    @JvmStatic
    fun setEnabled(enabled: Boolean) {
        PropertiesComponent.getInstance().setValue(KEY_ENABLED, enabled, true)
        log.info("HTML Preview ${if (enabled) "enabled" else "disabled"}")
    }

    /**
     * 原 HTML Render 插件是否已安装且处于启用态。
     * 平台查询异常（旧版/非常规发行版）按未启用处理，只影响提示不阻断功能。
     */
    @JvmStatic
    fun isOriginalHtmlRenderEnabled(): Boolean {
        return try {
            val id = PluginId.getId(ORIGINAL_HTML_RENDER_PLUGIN_ID)
            PluginManagerCore.isPluginInstalled(id) &&
                PluginManagerCore.getPlugin(id)?.isEnabled == true
        } catch (t: Throwable) {
            log.warn("HTML Preview: detect original HtmlRender plugin failed: ${t.message}")
            false
        }
    }
}