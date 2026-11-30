import { z } from "zod";
import { Id } from "./ids.js";

/**
 * Names. A username is the account's unique handle: lowercase letters, digits, dots and underscores.
 * A display name is what other people see by default, and need not be unique. Neither can be searched for;
 * a name is only ever looked up by the id of someone you already share a place with.
 */

export const USERNAME_RULES = { min: 3, max: 32 } as const;
export const DISPLAY_NAME_MAX = 32;

/** Names that could pass for the service or its staff. Compared against the lowercase username. */
export const RESERVED_USERNAMES = ["admin", "administrator", "bastion", "moderator", "mod", "staff", "support", "system", "official", "security", "dreadforged"];

export const Username = z
  .string()
  .trim()
  .toLowerCase()
  .min(USERNAME_RULES.min)
  .max(USERNAME_RULES.max)
  .regex(/^[a-z0-9_.]+$/, "letters, digits, dots and underscores only")
  .refine((v) => !v.startsWith(".") && !v.endsWith(".") && !v.includes(".."), "no leading, trailing or doubled dots")
  .refine((v) => !RESERVED_USERNAMES.includes(v), "reserved");

/** Printable text without control characters or line breaks. */
export const DisplayName = z
  .string()
  .trim()
  .min(1)
  .max(DISPLAY_NAME_MAX)
  // eslint-disable-next-line no-control-regex
  .refine((v) => !/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(v), "no control or direction characters");

export const Profile = z.object({
  username: z.string(),
  displayName: z.string().nullable(),
});
export type Profile = z.infer<typeof Profile>;

/** Send only what changes. `displayName: null` clears it. */
export const UpdateProfileRequest = z
  .object({ username: Username, displayName: DisplayName.nullable() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "nothing to update");
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequest>;

/** A nickname shown instead of the display name, in one server only. `null` goes back to the display name. */
export const UpdateNicknameRequest = z.object({ nick: DisplayName.nullable() }).strict();
export type UpdateNicknameRequest = z.infer<typeof UpdateNicknameRequest>;

export const LOOKUP_LIMIT = 100;

export const LookupProfilesRequest = z.object({ userIds: z.array(Id).min(1).max(LOOKUP_LIMIT) }).strict();
export type LookupProfilesRequest = z.infer<typeof LookupProfilesRequest>;

/** People without a profile are left out. */
export const LookupProfilesResponse = z.object({ profiles: z.record(Id, Profile) });
export type LookupProfilesResponse = z.infer<typeof LookupProfilesResponse>;
