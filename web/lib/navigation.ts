/**
 * Crossing an account boundary (sign-in, sign-up, sign-out, account deletion, expired session)
 * is a full page load, never a client-side navigation. With `cacheComponents`, Next.js keeps
 * visited routes mounted but hidden (React `<Activity>`), state included, so a client-side
 * navigation would carry one account's conversation into the next account's session in the
 * same tab. A full load drops all client state and every hidden route.
 */
export function crossAccountBoundary(path: "/" | "/login" | "/signup") {
  window.location.replace(path);
}
