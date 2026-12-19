package cn.oxfactory.mobile.preview

data class Worker(val id: String, val name: String, val role: String, val preview: String,
    val time: String, val unread: Int = 0, val busy: Boolean = false, val followed: Boolean = true,
    val grouped: Boolean = false, val manager: String? = null)

// All names/avatars are visual samples. No employee histories or runtime state are read.
val workers = listOf(
    Worker("genta", "元太", "程序员", "图片上传已调整，检查结果放在下面了。", "14:32", 2),
    Worker("baola", "豹拉", "移动端", "正在检查长消息和键盘收起后的布局。", "14:29", 1, true),
    Worker("niulai", "牛来", "工厂负责人", "收到，先把员工和用量这两块做好。", "14:18"),
    Worker("hushi", "胡适", "产品研究", "建议先把消息的状态定义清楚。", "13:56"),
    Worker("yugi", "武藤游戏", "前端", "两个动效方案已经整理好了。", "13:40", busy = true),
    Worker("conan", "柯南", "测试", "本轮检查通过，可以开始验收。", "昨天", followed = false),
    Worker("xiaolan", "小兰 · 长名称与多语言排版验证小组负责人", "设计", "长链接与很长的文件名也应该有稳定的排版，而不是撑开整行。", "昨天", followed = false),
    Worker("helper", "元太的测试助手", "测试", "用例已整理。", "昨天", grouped = true, manager = "元太")
)
fun filterWorkers(all: List<Worker>, query: String, filter: Int): List<Worker> = all.filter {
    !it.grouped && (filter != 1 || it.unread > 0) && (filter != 2 || it.followed) &&
        (query.isBlank() || "${it.name} ${it.role} ${it.preview}".contains(query.trim(), ignoreCase = true))
}
data class Usage(val input: Long, val output: Long, val cachedInput: Long) {
    init { require(input >= 0 && output >= 0 && cachedInput in 0..input) }
    val total: Long get() = input + output // Cache is a subset, not an extra category.
    val cacheRatio: Float get() = if (input == 0L) 0f else cachedInput.toFloat() / input
}
val sampleUsage = Usage(2_860_000, 380_000, 1_910_000)
data class DemoMessage(val id: Long, val workerId: String, val text: String, val accepted: Boolean)
fun validDraft(text: String) = text.isNotBlank() && text.length <= 20_000
fun avatarId(id: String) = when (id) {
    "genta", "helper" -> R.drawable.avatar_genta
    "baola" -> R.drawable.avatar_baola
    "niulai" -> R.drawable.avatar_niulai
    "hushi" -> R.drawable.avatar_hushi
    "yugi" -> R.drawable.avatar_yugi
    "conan" -> R.drawable.avatar_conan
    else -> R.drawable.avatar_xiaolan
}
