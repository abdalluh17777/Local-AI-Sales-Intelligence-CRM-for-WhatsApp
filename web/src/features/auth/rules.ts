/** Where to go after sign-in: only same-origin app paths, never back to /login or /setup. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  if (next.startsWith("/login") || next.startsWith("/setup")) return "/";
  return next;
}

/** Minimum password length for new accounts and password resets. */
export const PASSWORD_MIN = 8;
