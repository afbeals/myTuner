import type { Store } from "./database.js";
import type { Account, Media } from "./domain.js";
import { createMediaAuthorizer } from "./security.js";
import { createMediaProjector } from "./display-metadata.js";

interface GuideRow {
  programId: string;
  mediaId: string;
  startMs: number;
  endMs: number;
  offsetMs: number;
  kind: "program" | "commercial";
  available: number;
}

// The route checks profile/channel visibility before calling this reader.
// Read complete active airings before projecting the requested window. A
// window beginning inside a break must still resolve its owning episode.
export function readContentGuide(
  store: Store,
  account: Account,
  profileId: string,
  channelId: string,
  startMs: number,
  endMs: number,
) {
  const revision = store.db
    .prepare("SELECT revision_id FROM active_schedules WHERE channel_id=?")
    .get(channelId) as { revision_id: string } | undefined;
  if (!revision) return [];
  const rows = store.db
    .prepare(
      `
    WITH wanted AS (
      SELECT DISTINCT program_id FROM schedule_entries
      WHERE revision_id=? AND end_ms>? AND start_ms<?
    )
    SELECT e.program_id AS programId,e.media_id AS mediaId,e.start_ms AS startMs,
      e.end_ms AS endMs,e.offset_ms AS offsetMs,e.kind,
      CASE WHEN m.available=1 AND m.size=e.source_size AND m.mtime_ms=e.source_mtime_ms THEN 1 ELSE 0 END AS available
    FROM wanted w JOIN schedule_entries e ON e.revision_id=? AND e.program_id=w.program_id
    JOIN media m ON m.id=e.media_id ORDER BY e.start_ms,e.id
  `,
    )
    .all(
      revision.revision_id,
      startMs,
      endMs,
      revision.revision_id,
    ) as unknown as GuideRow[];
  const media = store.db
    .prepare("SELECT * FROM media WHERE id IN (SELECT value FROM json_each(?))")
    .all(
      JSON.stringify([...new Set(rows.map((row) => row.mediaId))]),
    ) as unknown as Media[];
  const authorized = createMediaAuthorizer(store, account, profileId);
  const allowed = new Map(
    media.filter(authorized).map((item) => [item.id, item]),
  );
  const project = createMediaProjector(store, [...allowed.values()]);
  const groups = new Map<string, GuideRow[]>();
  for (const row of rows) {
    const group = groups.get(row.programId) ?? [];
    group.push(row);
    groups.set(row.programId, group);
  }
  const labels = new Map<
    string,
    { title: string; seriesTitle: string | null }
  >();
  return [...groups.values()].flatMap((group) => {
    // Omit a whole airing when any of its required sources is forbidden;
    // hiding ad rows must never bypass the permission to play those ads.
    if (group.some((row) => !allowed.has(row.mediaId))) return [];
    const programs = group.filter((row) => row.kind === "program");
    const owner = programs[0];
    if (!owner || programs.some((row) => row.mediaId !== owner.mediaId))
      return [];
    let label = labels.get(owner.mediaId);
    if (!label) {
      const display = project(allowed.get(owner.mediaId)!);
      const metadata = JSON.parse(display.metadata_json);
      label = {
        title: display.title,
        seriesTitle:
          typeof metadata.seriesTitle === "string"
            ? metadata.seriesTitle.trim() || null
            : null,
      };
      labels.set(owner.mediaId, label);
    }
    return [
      {
        programId: owner.programId,
        mediaId: owner.mediaId,
        ...label,
        startMs: group[0]!.startMs,
        endMs: group[group.length - 1]!.endMs,
        available: programs.every((row) => Boolean(row.available)),
        hasUnavailableIntervals: group.some((row) => !row.available),
        partial:
          owner.offsetMs !== 0 ||
          group[0]!.kind !== "program" ||
          group.some((row, i) => i > 0 && group[i - 1]!.endMs !== row.startMs),
      },
    ];
  });
}
