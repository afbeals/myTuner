import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Store } from "../src/database.js";
import { readContentGuide } from "../src/guide.js";
import {
  initialState,
  persistSchedule,
  resolveLive,
} from "../src/scheduler.js";
import { account, profile, source, media, channel } from "./helpers.js";
import { inspectMetadata, saveMetadata } from "../src/display-metadata.js";
import { showKey } from "../src/library.js";
import type { Media } from "../src/domain.js";
import type { ScheduleEntry } from "../src/domain.js";

function fixture(t: import("node:test").TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const owner = account(store),
    p = profile(store, owner),
    ch = channel(store, owner);
  const shows = source(store, "/synthetic-shows", "shows"),
    ads = source(store, "/synthetic-ads", "commercials");
  const episode = media(store, shows.id, "Orbit/episode.mp4", 20000),
    ad = media(store, ads.id, "secret-ad.mp4", 3000);
  store.db
    .prepare("UPDATE media SET title='The Launch',metadata_json=? WHERE id=?")
    .run(JSON.stringify({ seriesTitle: "Orbit" }), episode.id);
  for (const s of [shows, ads])
    store.db
      .prepare(
        "INSERT INTO source_grants(profile_id,source_id,subtree) VALUES(?,?,'')",
      )
      .run(p, s.id);
  const first = randomUUID(),
    second = randomUUID();
  const entry = (
    programId: string,
    mediaId: string,
    kind: ScheduleEntry["kind"],
    startMs: number,
    endMs: number,
    offsetMs = 0,
  ): ScheduleEntry => ({
    id: randomUUID(),
    channelId: ch.id,
    programId,
    mediaId,
    kind,
    startMs,
    endMs,
    offsetMs,
  });
  const entries = [
    entry(first, episode.id, "program", 0, 10000),
    entry(first, ad.id, "commercial", 10000, 12000),
    entry(first, episode.id, "program", 12000, 22000, 10000),
    entry(first, ad.id, "commercial", 22000, 25000),
    entry(second, episode.id, "program", 25000, 45000),
  ];
  const revision = persistSchedule(store, ch.id, entries, initialState());
  const read = (start = 0, end = 45000) =>
    readContentGuide(store, owner, p, ch.id, start, end);
  return {
    store,
    owner,
    p,
    ch,
    shows,
    ads,
    episode,
    ad,
    first,
    second,
    entries,
    revision,
    read,
  };
}

test("content guide resolves complete owning airings inside mid-rolls and trailing breaks without changing delivery", (t) => {
  const f = fixture(t),
    before = JSON.stringify(
      f.store.db
        .prepare("SELECT * FROM schedule_entries ORDER BY start_ms")
        .all(),
    );
  const changes = f.store.db.prepare("SELECT total_changes() AS n").get()!.n;
  for (const [start, end] of [
    [0, 1000],
    [10000, 12000],
    [23000, 24000],
  ]) {
    const airings = f.read(start, end);
    assert.equal(airings.length, 1);
    assert.deepEqual(airings[0], {
      programId: f.first,
      mediaId: f.episode.id,
      title: "The Launch",
      seriesTitle: "Orbit",
      startMs: 0,
      endMs: 25000,
      available: true,
      hasUnavailableIntervals: false,
      partial: false,
    });
    assert.ok(!JSON.stringify(airings).includes("secret-ad"));
  }
  assert.equal(resolveLive(f.store, f.ch.id, 23000)!.entry.kind, "commercial");
  assert.equal(
    f.store.db.prepare("SELECT total_changes() AS n").get()!.n,
    changes,
  );
  assert.equal(
    JSON.stringify(
      f.store.db
        .prepare("SELECT * FROM schedule_entries ORDER BY start_ms")
        .all(),
    ),
    before,
  );
});

test("repeated files remain separate airings and guide windows are half open", (t) => {
  const f = fixture(t),
    all = f.read();
  assert.equal(all.length, 2);
  assert.equal(all[0]!.mediaId, all[1]!.mediaId);
  assert.notEqual(all[0]!.programId, all[1]!.programId);
  assert.equal(f.read(25000, 26000)[0]!.programId, f.second);
  assert.deepEqual(f.read(45000, 46000), []);
});

test("content projection enforces permissions on commercials as well as the owning program", (t) => {
  const f = fixture(t);
  f.store.db
    .prepare("DELETE FROM source_grants WHERE profile_id=? AND source_id=?")
    .run(f.p, f.ads.id);
  assert.deepEqual(f.read(23000, 24000), []);
  assert.equal(f.read().length, 1);
  assert.equal(f.read()[0]!.programId, f.second);
  f.store.db.prepare("DELETE FROM source_grants WHERE profile_id=?").run(f.p);
  assert.deepEqual(f.read(), []);
});

test("unavailable ad and programme fingerprints do not expose commercial identities or change clocks", (t) => {
  const f = fixture(t);
  f.store.db.prepare("UPDATE media SET available=0 WHERE id=?").run(f.ad.id);
  let airing = f.read(23000, 24000)[0]!;
  assert.equal(airing.available, true);
  assert.equal(airing.hasUnavailableIntervals, true);
  assert.equal(airing.endMs, 25000);
  f.store.db
    .prepare("UPDATE media SET size=size+1 WHERE id=?")
    .run(f.episode.id);
  airing = f.read(23000, 24000)[0]!;
  assert.equal(airing.available, false);
  assert.equal(airing.hasUnavailableIntervals, true);
  assert.equal(airing.mediaId, f.episode.id);
});

test("only the active revision is projected; an idle channel and superseded schedules produce no stale blocks", (t) => {
  const f = fixture(t);
  const next = f.entries.map((e) => ({
    ...e,
    id: randomUUID(),
    startMs: e.startMs + 100000,
    endMs: e.endMs + 100000,
  }));
  persistSchedule(f.store, f.ch.id, next, initialState());
  assert.deepEqual(f.read(), []);
  assert.equal(f.read(123000, 124000)[0]!.startMs, 100000);
  f.store.db
    .prepare("DELETE FROM active_schedules WHERE channel_id=?")
    .run(f.ch.id);
  assert.deepEqual(f.read(), []);
});

test("partially retained airings are marked and ad-only orphan groups never become programmes", (t) => {
  const f = fixture(t);
  f.store.db
    .prepare("DELETE FROM schedule_entries WHERE id=?")
    .run(f.entries[0]!.id);
  const airing = f.read(23000, 24000)[0]!;
  assert.equal(airing.partial, true);
  assert.equal(airing.startMs, 10000);
  f.store.db
    .prepare(
      "DELETE FROM schedule_entries WHERE revision_id=? AND program_id=? AND kind='program'",
    )
    .run(f.revision, f.first);
  assert.deepEqual(f.read(23000, 24000), []);
});

test("content guide preserves custom show and episode metadata independently", async (t) => {
  const f = fixture(t),
    admin = account(f.store, "admin");
  const item = f.store.db
    .prepare("SELECT * FROM media WHERE id=?")
    .get(f.episode.id) as unknown as Media;
  const show = {
    kind: "show" as const,
    sourceId: f.shows.id,
    key: showKey(item),
  };
  await saveMetadata(
    f.store,
    admin,
    f.p,
    show,
    inspectMetadata(f.store, show).revision,
    {
      title: { source: "manual", manual: "Custom Orbit" },
      description: { source: "automatic" },
    },
  );
  const episode = { kind: "media" as const, mediaId: f.episode.id };
  await saveMetadata(
    f.store,
    admin,
    f.p,
    episode,
    inspectMetadata(f.store, episode).revision,
    {
      title: { source: "manual", manual: "Episode Override" },
      description: { source: "automatic" },
    },
  );
  const airing = f.read(23000, 24000)[0]!;
  assert.equal(airing.seriesTitle, "Custom Orbit");
  assert.equal(airing.title, "Episode Override");
});
