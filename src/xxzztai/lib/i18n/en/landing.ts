import type { TranslateValue } from "../core"

/** landing copy. 首页与介绍页可见的文案。 */
export const landing: Record<string, TranslateValue> = {
  "常见问题": "FAQ",
  "你可能想问的几件事": "A few things you may be wondering",
  "我的 API Key 存在哪？会被上传吗？": "Where is my API key stored? Is it uploaded?",
  "保存在运行小说写作台的电脑或自有服务器的 SQLite 数据库中。调用 DeepSeek 时，会把 Key 发给 DeepSeek 官方用于鉴权；小说写作台没有自有中转服务器。界面展示时会掩码，也不会把 Key 写进 AI 日志。":
    "It lives in the SQLite database on the machine or server that runs the writing desk. When you call DeepSeek, the key is sent to DeepSeek for authentication only; the writing desk has no relay server of its own. The interface masks it, and it is never written to the AI log.",
  "支持哪些模型？": "Which models are supported?",
  "本构建专精 DeepSeek：填入 DeepSeek 官方 API Key 后，助手与写作任务共用默认的 DeepSeek 模型，可在设置或 AI 面板切换模型与思考程度。其他服务商适配已移除；没有 API Key 时可使用内置的离线演示模式。":
    "This build focuses on DeepSeek. After you enter a DeepSeek API key, the assistant and the writing tasks share the default DeepSeek model; you can switch models and reasoning levels in Settings or the AI panel. Other providers have been removed. Without an API key you can use the built-in offline demo mode.",
  "我的书稿数据在哪？怎么备份？": "Where is my manuscript data, and how do I back it up?",
  "保存在本机的 SQLite 文件里，默认是 $DSH_HOME/xxzztai/xxzztai.db。「设置 → 数据」可以查看实际位置并打开所在文件夹。单本书也可以导出为 Markdown / TXT。":
    "It is stored in a local SQLite file, by default $DSH_HOME/xxzztai/xxzztai.db. Settings → Data shows the real location and opens its folder. Each book can also be exported as Markdown / TXT.",
  "能导入已有的 TXT 小说吗？": "Can I import an existing TXT novel?",
  "可以。在「设置 → 数据」里选择 TXT 文件，小说写作台会按「第 N 章」等标题自动切分，先预览再确认入库；也可以选择作为单章导入，或指定导入到某一卷。":
    "Yes. Pick a TXT file under Settings → Data and the writing desk splits it on headings such as “Chapter N”. You preview the result before it is written; you can also import it as a single chapter or target a specific volume.",
  "能商用吗？": "Can I use it commercially?",
  "软件本身不行。小说写作台采用 PolyForm Noncommercial 1.0.0：可以自己用、学习、修改和分享，不能出售，也不能放进商业产品或收费服务。你写出的小说版权归你；模型输出的使用范围以你所选模型服务商的条款为准。":
    "Not the software itself. The writing desk is licensed under PolyForm Noncommercial 1.0.0: you may use, study, modify and share it, but you may not sell it or include it in a commercial product or paid service. You own the novels you write; model output is governed by the terms of the provider you choose.",
  "需要联网或注册账号吗？": "Do I need a network connection or an account?",
  "不需要注册，也不需要登录。除了调用 DeepSeek API 需要网络之外，写作、建档、大纲、导入导出全部离线可用；不填 Key 时可用内置的离线演示模式，全程断网也能体验完整流程。":
    "No registration and no login. Apart from calling the DeepSeek API, writing, filing, outlining, importing and exporting all work offline. Without a key you can use the built-in offline demo mode and go through the whole flow with the network disconnected.",
}
