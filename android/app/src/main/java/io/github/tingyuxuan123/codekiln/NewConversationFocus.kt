package io.github.tingyuxuan123.codekiln

/** UI focus authority, independent from the app-owned operation lifetime. */
internal class NewConversationFocus {
    var token: Long = 0; private set
    private var visible = false
    private var hostId = ""
    fun enter() { token++; visible = true; hostId = "" }
    fun host(value: String) { if (hostId != value) { token++; hostId = value } }
    fun leave() { if (visible) token++; visible = false }
    fun accepts(pageToken: Long, host: String) = visible && pageToken == token && host == hostId
}
