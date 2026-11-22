import { z } from "zod";
import { Id } from "./ids.js";

/**
 * Moving message history from one of a person's devices to a new one.
 *
 * The devices agree a key between themselves (ECDH, with the new device
 * committing to its key first so the server cannot pick keys that make the
 * check code match) and the old device encrypts the history under it. The
 * server only relays opaque values for a few minutes and then deletes them.
 *
 *   new device   POST   /transfers                 commitment to its public key
 *   old device   GET    /transfers                 sees the waiting transfer
 *   old device   POST   /transfers/:id/accept      its own public key
 *   new device   POST   /transfers/:id/reveal      its public key (must match the commitment)
 *   both         compare a short check code on screen; the old device confirms
 *   old device   POST   /transfers/:id/offer       the encrypted history
 *   new device   GET    /transfers/:id, then DELETE it
 */

export const TRANSFER_LIMITS = {
  /** A transfer and everything in it is deleted after this long. */
  ttlMs: 15 * 60 * 1000,
  /** Largest encrypted history, as base64 characters. */
  maxCiphertextChars: 1_000_000,
  /** Request body limit for the offer, with room for the JSON around it. */
  maxOfferBodyBytes: 1_050_000,
} as const;

const B64 = z.string().min(1).regex(/^[A-Za-z0-9+/]+={0,2}$/);

export const StartTransferRequest = z.object({ commitment: B64.max(64) });
export type StartTransferRequest = z.infer<typeof StartTransferRequest>;

export const TransferKeyRequest = z.object({ publicKey: B64.max(200) });
export type TransferKeyRequest = z.infer<typeof TransferKeyRequest>;

export const OfferTransferRequest = z.object({ ciphertext: B64.max(TRANSFER_LIMITS.maxCiphertextChars) });
export type OfferTransferRequest = z.infer<typeof OfferTransferRequest>;

export const Transfer = z.object({
  id: Id,
  /** The new device that asked. */
  newDeviceId: Id,
  commitment: z.string(),
  /** The accepting device's key, once it has accepted. */
  oldPublicKey: z.string().nullable(),
  /** The new device's key, once it has revealed it. */
  newPublicKey: z.string().nullable(),
  /** The history has been uploaded. */
  ready: z.boolean(),
  expiresAt: z.number(),
  /** Only returned to the new device, and only once ready. */
  ciphertext: z.string().optional(),
});
export type Transfer = z.infer<typeof Transfer>;
