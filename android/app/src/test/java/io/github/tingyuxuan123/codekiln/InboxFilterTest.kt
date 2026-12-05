package io.github.tingyuxuan123.codekiln

import io.codekiln.kit.Catalog
import io.codekiln.kit.CatalogProject
import io.codekiln.kit.CatalogSession
import io.github.tingyuxuan123.codekiln.ui.visibleInboxSessions
import org.junit.Assert.assertEquals
import org.junit.Test

class InboxFilterTest {
    @Test
    fun filtersArchivedSessionsAndArchivedProjectsAndSortsPinnedFirst() {
        val host = ComputerUi(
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
                ),
            ),
        )
        val visible = visibleInboxSessions(host, priority = 2, search = "")
        assertEquals(listOf("s-pin", "s-new", "s-old"), visible.map { it.id })
        val searched = visibleInboxSessions(host, priority = 2, search = "newer")
        assertEquals(listOf("s-new"), searched.map { it.id })
    }
}
