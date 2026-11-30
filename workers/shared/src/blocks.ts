import { z } from "zod";
import { Id } from "./ids.js";

/** Most people one account can block. */
export const BLOCK_LIMIT = 1000;

export const BlockedUser = z.object({ userId: Id, createdAt: z.number().int() });
export type BlockedUser = z.infer<typeof BlockedUser>;
