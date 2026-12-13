// SRV-PUSH: the closed set of push categories and the mapping from in-app
// notification kinds. A kind that is not listed never produces a push.

export const PUSH_CATEGORIES = ["revision", "deadline", "mentor_comment"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

const CATEGORY_BY_KIND: ReadonlyMap<string, PushCategory> = new Map<string, PushCategory>([
  ["returned_for_revision", "revision"],
  ["revision_sent", "revision"],
  ["deadline_reminder", "deadline"],
  ["comment_posted", "mentor_comment"],
]);

/** The push category of an in-app notification kind, or undefined when it has none. */
export function pushCategoryOf(notificationKind: string): PushCategory | undefined {
  return CATEGORY_BY_KIND.get(notificationKind);
}
