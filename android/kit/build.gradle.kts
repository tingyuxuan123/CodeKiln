import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    `java-library`
    alias(libs.plugins.kotlin.jvm)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }
dependencies {
    api(libs.kotlinx.serialization.json)
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.bouncycastle:bcprov-jdk18on:1.83")
    implementation(libs.okhttp)
    testImplementation(libs.kotlin.test.junit)
    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.kotlinx.coroutines.test)
}
tasks.test {
    val vectors = rootProject.file("../packages/remote/vectors")
    inputs.dir(vectors).withPathSensitivity(PathSensitivity.RELATIVE)
    systemProperty("codekiln.remote.vectors", vectors.absolutePath)
    systemProperty("codekiln.relay.vectors", rootProject.file("../packages/relay-go/relay/testdata/relay-vectors.json").absolutePath)
}

val interop by sourceSets.creating
configurations[interop.implementationConfigurationName].extendsFrom(configurations.testImplementation.get())
configurations[interop.runtimeOnlyConfigurationName].extendsFrom(configurations.testRuntimeOnly.get())
dependencies { add(interop.implementationConfigurationName, sourceSets.main.get().output) }
tasks.register<Test>("interopTest") {
    description = "Opt-in JVM client against a real Node RemoteHost fixture (pair/RPC/binary/resume)"
    group = "verification"
    testClassesDirs = interop.output.classesDirs
    classpath = interop.runtimeClasspath
    providers.systemProperty("codekiln.interop.fixture").orNull?.let { systemProperty("codekiln.interop.fixture", it) }
    testLogging { showStandardStreams = true; events("passed", "failed") }
    doNotTrackState("A fresh real Node/JVM handshake and resume is required")
}
