import { describe, expect, it } from "vitest";
import { decryptSecrets, encryptSecrets, socialWatchConfigSchema, DEFAULT_CONFIG } from "../../src/services/socialWatch/config";
import { mapInstagramMedia, normalizeInstagramHandle, usagePercent } from "../../src/services/socialWatch/instagram";
import { isTakingOff, median, metricOf, newPostMessage, thresholdAt } from "../../src/services/socialWatch/tracker";
import { normalizeYoutubeHandle, parseYoutubeFeed } from "../../src/services/socialWatch/youtube";

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>AdviceWithErin</title>
 <author><name>AdviceWithErin</name><uri>https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv</uri></author>
 <entry>
  <id>yt:video:iPhhNdEOqmw</id>
  <yt:videoId>iPhhNdEOqmw</yt:videoId>
  <title>She got a new job &amp; a raise 😳</title>
  <link rel="alternate" href="https://www.youtube.com/shorts/iPhhNdEOqmw"/>
  <published>2026-12-07T16:49:19+00:00</published>
  <media:group>
   <media:community>
    <media:starRating count="4760" average="5.00" min="1" max="5"/>
    <media:statistics views="75226"/>
   </media:community>
  </media:group>
 </entry>
 <entry>
  <id>yt:video:w5S6vKgjeRY</id>
  <yt:videoId>w5S6vKgjeRY</yt:videoId>
  <title>How To (Actually) Get a New Job in 2026</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=w5S6vKgjeRY"/>
  <published>2026-03-01T12:00:00+00:00</published>
  <media:group><media:community><media:starRating count="11086"/><media:statistics views="358000"/></media:community></media:group>
 </entry>
</feed>`;

describe("YouTube", () => {
  it("normalizes handles, links and channel IDs", () => {
    expect(normalizeYoutubeHandle("@AdviceWithErin")).toBe("@AdviceWithErin");
    expect(normalizeYoutubeHandle("https://www.youtube.com/@teal_hq/videos")).toBe("@teal_hq");
    expect(normalizeYoutubeHandle("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv")).toBe("UCabcdefghijklmnopqrstuv");
    expect(normalizeYoutubeHandle("your_finance_brother")).toBe("@your_finance_brother");
    expect(normalizeYoutubeHandle("not a handle!")).toBeNull();
  });

  it("parses the feed: shorts, stats, entities", () => {
    const { name, items } = parseYoutubeFeed(FEED);
    expect(name).toBe("AdviceWithErin");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      externalId: "iPhhNdEOqmw",
      title: "She got a new job & a raise 😳",
      kind: "short",
      url: "https://www.youtube.com/shorts/iPhhNdEOqmw",
      views: 75226,
      likes: 4760,
    });
    expect(items[0].publishedAt.toISOString()).toBe("2026-12-07T16:49:19.000Z");
    expect(items[1].kind).toBe("video");
  });
});

describe("Instagram", () => {
  it("normalizes usernames and profile links", () => {
    expect(normalizeInstagramHandle("@JoblessAaron")).toBe("joblessaaron");
    expect(normalizeInstagramHandle("https://www.instagram.com/langstaff.greg/")).toBe("langstaff.greg");
    expect(normalizeInstagramHandle("bad name")).toBeNull();
  });

  it("maps media, including hidden like counts", () => {
    const items = mapInstagramMedia([
      { id: "1", permalink: "https://instagram.com/p/1", timestamp: "2026-12-08T10:00:00+0000", media_product_type: "REELS", like_count: 30, comments_count: 2 },
      { id: "2", permalink: "https://instagram.com/p/2", timestamp: "2026-12-07T10:00:00+0000", media_type: "CAROUSEL_ALBUM", comments_count: 5 },
      { id: "3", permalink: "", timestamp: "2026-12-07T10:00:00+0000" },
    ]);
    expect(items.map((i) => i.kind)).toEqual(["reel", "carousel"]);
    expect(items[1].likes).toBeNull();
  });

  it("reads Meta's usage headers", () => {
    const h = new Headers({ "x-business-use-case-usage": JSON.stringify({ "123": [{ call_count: 40, total_time: 87, total_cputime: 5 }] }) });
    expect(usagePercent(h)).toBe(87);
    expect(usagePercent(new Headers())).toBe(0);
  });
});

describe("taking off", () => {
  const thresholds = DEFAULT_CONFIG.hotThresholds;

  it("judges YouTube by views and Instagram by likes + comments", () => {
    expect(metricOf("youtube", { views: 100, likes: 5, comments: null })).toBe(100);
    expect(metricOf("instagram", { views: null, likes: 600, comments: 40 })).toBe(640);
    expect(metricOf("instagram", { views: null, likes: null, comments: null })).toBeNull();
  });

  it("needs at least three older posts for a baseline", () => {
    expect(median([1000, null, 2000])).toBeNull();
    expect(median([1000, 1100, 1000, 1200, 1050])).toBe(1050);
  });

  it("applies the latest checkpoint passed, and nothing before the first", () => {
    expect(thresholdAt(thresholds, 0.5)).toBeNull();
    expect(thresholdAt(thresholds, 3.2)).toEqual({ hours: 3, ratio: 0.5 });
    expect(isTakingOff(640, 1050, thresholds, 3.2, 12)).toBe(true);
    expect(isTakingOff(400, 1050, thresholds, 3.2, 12)).toBe(false);
    expect(isTakingOff(5000, 1050, thresholds, 13, 12)).toBe(false);
  });
});

describe("settings", () => {
  it("validates the Telegram chat and sorts thresholds", () => {
    const ok = socialWatchConfigSchema.parse({ ...DEFAULT_CONFIG, telegramChatId: "-1005683756404", hotThresholds: [{ hours: 6, ratio: 0.8 }, { hours: 1, ratio: 0.25 }] });
    expect(ok.hotThresholds[0].hours).toBe(1);
    expect(socialWatchConfigSchema.safeParse({ ...DEFAULT_CONFIG, telegramChatId: "https://t.me/x" }).success).toBe(false);
    expect(socialWatchConfigSchema.safeParse({ ...DEFAULT_CONFIG, telegramChatId: "@moxiealerts" }).success).toBe(true);
  });

  it("encrypts secrets at rest and refuses tampered data", () => {
    const stored = encryptSecrets({ telegramBotToken: "123456:abc" });
    expect(JSON.stringify(stored)).not.toContain("123456:abc");
    expect(decryptSecrets(stored)).toEqual({ telegramBotToken: "123456:abc" });
    expect(() => decryptSecrets({ ...stored, data: Buffer.from("tampered").toString("base64") })).toThrow();
  });
});

describe("messages", () => {
  it("escapes HTML from creators' titles", () => {
    const html = newPostMessage(
      "youtube",
      "<b>Erin</b>",
      { externalId: "x", title: "Get <hired> & paid", url: "https://youtu.be/x?a=1&b=2", kind: "short", publishedAt: new Date(Date.now() - 5 * 60_000), views: 1200, likes: null, comments: null },
    );
    expect(html).toContain("&lt;b&gt;Erin&lt;/b&gt;");
    expect(html).toContain("Get &lt;hired&gt; &amp; paid");
    expect(html).toContain("https://youtu.be/x?a=1&amp;b=2");
    expect(html).toContain("5 min ago");
    expect(html).toContain("1.2K views");
  });
});
