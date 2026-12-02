/**
 * Key sealing (NFR5.1). One implementation, in `@ce/db`, because the `migrate` image (which ships
 * only `db/src`) checks and re-seals keys with the same code (security design, start-up check).
 */
export {
  KeyringError,
  openKey,
  parseKeyring,
  sealKey,
  type Keyring,
  type Opened,
  type Sealed,
  type SealedFor,
} from '@ce/db/ai-key-seal';
