package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.Catalog
import io.codekiln.kit.CatalogProject
import io.codekiln.kit.CatalogSession
import io.codekiln.kit.ContextUsage
import io.github.tingyuxuan123.codekiln.ui.inbox.InboxFilter
import io.github.tingyuxuan123.codekiln.ui.inbox.InboxSection
import io.github.tingyuxuan123.codekiln.ui.inbox.contextLabel
import io.github.tingyuxuan123.codekiln.ui.inbox.inboxCounts
import io.github.tingyuxuan123.codekiln.ui.inbox.inboxSections
import io.github.tingyuxuan123.codekiln.ui.inbox.relativeTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class InboxFilterTest {
    private val host = ComputerUi(
        id = "host-1",
        name = "MacBook",
        catalog = Catalog(
            projects = listOf(
                CatalogProject("p-active", "Active", "local", archived = false),
                CatalogProject("p-archived", "ArchivedProj", "local", archived = true),
            ),
            sessions = listOf(
                CatalogSession("s-old", "p-active", "Older", "Active", "idle", updatedAt = 100),
                CatalogSession("s-new", "p-active", "Newer", "Active", "idle", updatedAt = 200),
                CatalogSession("s-pin", "p-active", "Pinned", "Active", "idle", updatedAt = 50, pinned = true),
                CatalogSession("s-arch", "p-active", "ArchivedSession", "Active", "idle", updatedAt = 300, archived = true),
                CatalogSession("s-proj-arch", "p-archived", "InArchivedProj", "ArchivedProj", "idle", updatedAt = 400),
                CatalogSession("s-ask", "p-active", "NeedsAnswer", "Active", "running", pendingAsks = 1, updatedAt = 150),
                CatalogSession("s-run", "p-active", "Running", "Active", "running", updatedAt = 120),
            ),
        ),
    )

    @Test
    fun hidesArchivedAndSortsPinnedFirst() {
        val ids = inboxSections(listOf(host), InboxFilter.ALL, "").flatMap { it.sessions.map(CatalogSession::id) }
        assertEquals(listOf("s-ask", "s-run", "s-pin", "s-new", "s-old"), ids)
    }

    @Test
    fun searchMatchesTitleProjectAndComputer() {
        assertEquals(listOf("s-new"), inboxSections(listOf(host), InboxFilter.ALL, "newer").flatMap { it.sessions.map(CatalogSession::id) })
        assertEquals(0, inboxSections(listOf(host), InboxFilter.ALL, "absent").size)
        assertEquals(5, inboxSections(listOf(host), InboxFilter.ALL, "macbook").flatMap { it.sessions }.size)
    }

    @Test
    fun attentionAndRunningFiltersExcludeEachOther() {
        val attention = inboxSections(listOf(host), InboxFilter.ATTENTION, "").flatMap { it.sessions.map(CatalogSession::id) }
        assertEquals(listOf("s-ask"), attention)
        val running = inboxSections(listOf(host), InboxFilter.RUNNING, "").flatMap { it.sessions.map(CatalogSession::id) }
        assertEquals(listOf("s-run"), running)
    }

    @Test
    fun sectionsSplitAttentionRunningAndRestingWithoutDuplicates() {
        val sections = inboxSections(listOf(host), InboxFilter.ALL, "")
        assertEquals(listOf(InboxSection.ATTENTION, InboxSection.RUNNING, InboxSection.RESTING), sections.map { it.kind })
        assertEquals(listOf("s-ask"), sections[0].sessions.map(CatalogSession::id))
        assertEquals(listOf("s-run"), sections[1].sessions.map(CatalogSession::id))
        assertEquals(listOf("s-pin", "s-new", "s-old"), sections[2].sessions.map(CatalogSession::id))
    }

    @Test
    fun groupingDoesNotRescanTheCatalogForEachSession() {
        val sessions = List(128) { index ->
            CatalogSession("s-$index", "p-active", "Session $index", "Active", "idle", updatedAt = index.toLong())
        }
        var reads = 0
        val catalogSessions = object : AbstractList<CatalogSession>() {
            override val size = sessions.size
            override fun get(index: Int): CatalogSession {
                reads++
                return sessions[index]
            }
        }
        val crowdedHost = host.copy(catalog = host.catalog.copy(sessions = catalogSessions))

        val group = inboxSections(listOf(crowdedHost), InboxFilter.ALL, "").single()

        assertEquals(sessions.asReversed(), group.sessions)
        assertTrue("Read $reads entries for ${sessions.size} sessions", reads <= 2 * sessions.size)
    }

    @Test
    fun groupsByProjectWhenAsked() {
        val groups = inboxSections(listOf(host), InboxFilter.PROJECT, "")
        assertEquals(listOf("Active"), groups.map { it.projectName })
        assertTrue(groups.single().sessions.size == 5)
    }

    @Test
    fun countsCoverEveryPairedComputer() {
        val counts = inboxCounts(listOf(host))
        assertEquals(1, counts.attention)
        assertEquals(1, counts.running)
    }

    @Test
    fun relativeTimeReadsAsAQueueWouldSayIt() {
        val now = 1_700_000_000_000L
        assertEquals("刚刚", relativeTime(now - 20_000, now))
        assertEquals("5 分钟前", relativeTime(now - 5 * 60_000, now))
        assertEquals("2 小时前", relativeTime(now - 2 * 3_600_000, now))
        assertEquals("昨天", relativeTime(now - 26 * 3_600_000, now))
        assertEquals("3 天前", relativeTime(now - 3 * 24 * 3_600_000, now))
        assertEquals("", relativeTime(0, now))
    }

    @Test
    fun contextUsageFormatsOnlyWhenTheWindowIsKnown() {
        assertEquals("84k / 200k · 42%", contextLabel(CatalogSession("a", "p", "t", "n", "running", context = ContextUsage(84_200, 200_000))))
        assertEquals("1.2k", contextLabel(CatalogSession("b", "p", "t", "n", "running", context = ContextUsage(1_200, null))))
        assertEquals(null, contextLabel(CatalogSession("c", "p", "t", "n", "idle")))
    }
}
