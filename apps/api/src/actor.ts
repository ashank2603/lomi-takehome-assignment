/** The authenticated user (or the system) performing a write. */
export interface Actor {
  /** Null for the system (seed). */
  id: string | null;
  name: string;
  email: string | null;
}

export const SYSTEM_SEED: Actor = { id: null, name: "System (seed)", email: null };
