package cn.oxfactory.mobile.preview

import java.net.URI

/** A QR only selects an endpoint. It cannot grant access, launch URLs, replace an
 * existing login, or carry a secret. Connect still goes through the ordinary Hub flow. */
fun parseDesktopQr(raw:String):String? = runCatching {
    require(raw.length in 1..150 && raw == raw.trim() && raw.none { it.isWhitespace() || it.isISOControl() })
    val uri=URI(raw)
    val host=uri.host ?: error("host")
    val octets=host.split('.').map { part ->
        require(part.matches(Regex("0|[1-9][0-9]{0,2}")))
        part.toInt().also { require(it in 0..255) }
    }
    require(octets.size==4 && (octets[0]==10 || octets[0]==192 && octets[1]==168 || octets[0]==172 && octets[1] in 16..31))
    val origin=normalizeHub(raw)
    require(raw==origin || raw==origin+"/")
    require(origin.startsWith("https://") || origin==HOME_LAN_HTTP_ORIGIN)
    origin
}.getOrNull()
