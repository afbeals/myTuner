package tv.mytuner.app

import org.junit.Assert.*
import org.junit.Test

class GuidePresentationTest {
    @Test
    fun programmingUsesTheShowNameInsteadOfTheEpisodeName() {
        assertEquals("Orbit", GuidePresentation.programTitle(" Orbit ", "The Launch"))
    }

    @Test
    fun moviesCustomVideosAndOlderServersUseTheMediaTitle() {
        assertEquals("Night Flight", GuidePresentation.programTitle(null, "Night Flight"))
        assertEquals("Holiday video", GuidePresentation.programTitle("  ", "Holiday video"))
        assertEquals("Scheduled video", GuidePresentation.programTitle(null, "  "))
    }

    @Test
    fun sidebarKeepsEpisodeDetailsBeforeChannelDetails() {
        val sections = GuidePresentation.details("The Launch", "The crew departs.", "Space Channel", "Our science fiction channel.")
        assertEquals(listOf(
            GuidePresentation.Kind.EPISODE_TITLE,
            GuidePresentation.Kind.EPISODE_DESCRIPTION,
            GuidePresentation.Kind.CHANNEL_TITLE,
            GuidePresentation.Kind.CHANNEL_DESCRIPTION,
        ), sections.map { it.kind })
        assertEquals(listOf("The Launch", "The crew departs.", "Space Channel", "Our science fiction channel."), sections.map { it.text })
    }

    @Test
    fun absentDescriptionsDoNotRepeatTheTitleOrShowLiteralNull() {
        val sections = GuidePresentation.details(" Night Flight ", null, " Movies ", "  ")
        assertEquals("Night Flight", sections[0].text)
        assertEquals("No description available.", sections[1].text)
        assertEquals("Movies", sections[2].text)
        assertEquals("", sections[3].text)
    }
}
