package com.zcode.ideaplugin.ui

import java.io.File

/**
 * 内置浏览器设置（与 ZCode 客户端共用同一份插件配置）：
 *
 * 浏览器控制开关 = 官方启用状态：`~/.zcode/cli/config.json` 的 plugins.enabledPlugins
 * 显式 false 即禁用，缺省按官方默认启用（browser-use 的 defaultEnabled=true）。
 * data/ 目录只是插件初始化产物的残留——禁用不删除，"目录存在"不能当启用判据；
 * 启停统一走官方 plugins/setEnabled RPC，客户端与插件设置页改的是同一份配置。
 * （曾实现直接删 data 目录的开关，但 zcode.cjs 加载插件时会 mkdirSync 重建，
 * 禁用必须重启后端、中断进行中对话，遂改为官方 RPC 写配置。）
 *
 * （「忽略证书校验」开关曾于 0.2.3 实现后移除：注入通道 JCEF 启动参数
 * appRequiredArgumentsProvider EP 工作正常，但 IntelliJ 的 JCEF 对证书错误有自带的
 * "另存为可信站点"弹窗接管，开关开与不开都会弹，功能无实际意义。）
 */
object ZCodeBrowserSettingStore {

    /** Browser Use 官方插件（zcode-plugins-official 市场）*/
    private const val PLUGIN_ID = "browser-use@zcode-plugins-official"

    /** ~/.zcode/cli/plugins/（config.json 同根；浏览器控制与本插件的其他 CLI 配置共用此树）*/
    fun pluginsRoot(home: String = System.getProperty("user.home")): File =
        File(File(File(home, ".zcode"), "cli"), "plugins")

    /** 安装判据：cache/zcode-plugins-official/browser-use/ 下有任意版本目录 */
    fun isPluginInstalled(home: String = System.getProperty("user.home")): Boolean {
        val versions = File(File(File(pluginsRoot(home), "cache"), "zcode-plugins-official"), "browser-use")
        return versions.isDirectory && versions.list()?.isNotEmpty() == true
    }

    /** 浏览器控制是否开启：插件已安装且 config.json 未显式禁用（缺省=官方默认启用）*/
    fun isBrowserControlEnabled(home: String = System.getProperty("user.home")): Boolean =
        isPluginInstalled(home) && PLUGIN_ID !in SlashCommandScanner.disabledPluginIds(pluginsRoot(home))
}
