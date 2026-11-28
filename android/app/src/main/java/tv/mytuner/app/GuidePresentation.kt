package tv.mytuner.app

object GuidePresentation {
    enum class Kind { EPISODE_TITLE, EPISODE_DESCRIPTION, CHANNEL_TITLE, CHANNEL_DESCRIPTION }
    data class Section(val kind: Kind, val text: String)

    fun programTitle(seriesTitle: String?, mediaTitle: String?): String =
        seriesTitle?.trim()?.takeIf { it.isNotEmpty() }
            ?: mediaTitle?.trim()?.takeIf { it.isNotEmpty() }
            ?: "Scheduled video"

    fun details(
        title: String?,
        description: String?,
        channelTitle: String?,
        channelDescription: String?,
    ): List<Section> = listOf(
        Section(Kind.EPISODE_TITLE, title?.trim()?.takeIf { it.isNotEmpty() } ?: "Scheduled video"),
        Section(Kind.EPISODE_DESCRIPTION, description?.trim()?.takeIf { it.isNotEmpty() } ?: "No description available."),
        Section(Kind.CHANNEL_TITLE, channelTitle?.trim()?.takeIf { it.isNotEmpty() } ?: "Your channel"),
        Section(Kind.CHANNEL_DESCRIPTION, channelDescription?.trim().orEmpty()),
    )
}
