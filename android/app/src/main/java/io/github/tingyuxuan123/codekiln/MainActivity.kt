package io.github.tingyuxuan123.codekiln

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import io.github.tingyuxuan123.codekiln.ui.RemoteApp

class MainActivity : ComponentActivity() {
    private val link = mutableStateOf<String?>(null)
    private val remote get() = (application as CodeKilnApplication).remote
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState); enableEdgeToEdge()
        if (savedInstanceState == null) link.value = intent?.dataString?.takeIf { it.startsWith("codekiln://pair#") }
        // RemoteApp 自己按偏好选主题，Activity 不再套一层，避免两套 EnsoTheme 叠在一起。
        setContent { RemoteApp(remote, link.value) { link.value = null } }
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); link.value = intent.dataString?.takeIf { it.startsWith("codekiln://pair#") } }
    override fun onStart() { super.onStart(); remote.setBackground(false) }
    override fun onStop() { remote.setBackground(true); super.onStop() }
}
