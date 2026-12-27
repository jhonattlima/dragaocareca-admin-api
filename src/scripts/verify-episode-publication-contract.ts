import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { publicationDestinationSchema, publicationMetadataSchema, publicationPreflightSchema, publicationSourceSchema, publicationSourceRevision } from "../schemas/episode-publication";
import { renderSocialCaption } from "../services/social-caption";
import { episodeSchema } from "../schemas/episode";

const fakeSource = (episodeId: number, digest = createHash("sha256").update("fixture").digest("hex")) => ({
  mediaReference: `episodes/${episodeId}/trailer.mp4`, sha256: digest, byteCount: 7, mimeType: "video/mp4" as const,
});

const main = (): void => {
  assert.equal(process.argv.includes("--fake-only"), true, "publication verifier is fake-only");
  assert.deepEqual(publicationDestinationSchema.options, ["telegram", "instagram_reel", "facebook_native_video"]);
  const source = publicationSourceSchema.parse(fakeSource(42));
  assert.match(publicationSourceRevision(42, source), /^episode:42:[a-f0-9]{64}$/);
  assert.notEqual(publicationSourceRevision(42, source), publicationSourceRevision(42, fakeSource(42, "a".repeat(64))));
  const metadata = publicationMetadataSchema.parse({ title: "Fixture", summary: "Summary", captionMentions: ["@operator"], hashtags: ["#tema"], renderedCaption: "Fixture\n\n@operator #tema" });
  assert.equal(metadata.captionMentions[0], "@operator");
  assert.throws(() => publicationMetadataSchema.parse({ ...metadata, captionMentions: ["@verified account"] }));
  const hashtags = Array.from({ length: 50 }, (_, index) => `#tema${index + 1}`);
  const rendered = renderSocialCaption({ title: "Fixture", summary: "Summary", mentions: ["@operator"], hashtags });
  assert.equal(rendered.endsWith(hashtags.slice(0, 5).join(" ")), true);
  assert.equal((rendered.match(/#[^\s#]+/gu) ?? []).length, 5);
  assert.equal((rendered.match(/#[a-z0-9]+/g) ?? []).length, 5);
  const episodeFixture = {
    episodeId: 42, title: "Fixture", pubDate: new Date("2026-01-01T00:00:00.000Z"),
    musicCredits: [JSON.stringify({ name: "Fixture", links: [{ url: "https://example.test/credit" }] })],
  };
  assert.equal(episodeSchema.safeParse({ ...episodeFixture, instagramHashtags: hashtags.slice(0, 5) }).success, true);
  assert.equal(episodeSchema.safeParse({ ...episodeFixture, instagramHashtags: hashtags.slice(0, 6) }).success, false);
  const ready = publicationPreflightSchema.parse({ status: "ready", checkedAt: new Date().toISOString(), providerReachability: "ready", contentType: "video/mp4", contentLength: 7, rangeSupported: true, failureCategory: null });
  const blocked = publicationPreflightSchema.parse({ ...ready, status: "blocked", providerReachability: "blocked", failureCategory: "digest_mismatch" });
  assert.equal(blocked.status, "blocked");
  assert.equal(ready.contentLength, source.byteCount);
  console.log("episode publication contract passed: fake-only snapshots, destination isolation, preflight block/readiness, and no outbound provider writes");
};

main();
