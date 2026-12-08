export type SocialPlatform = "youtube" | "instagram";
export const SOCIAL_PLATFORMS = ["youtube", "instagram"] as const;

/** One post as a platform's feed returns it. */
export interface FeedItem {
  externalId: string;
  title: string | null;
  url: string;
  kind: string;
  publishedAt: Date;
  views: number | null;
  likes: number | null;
  comments: number | null;
}
