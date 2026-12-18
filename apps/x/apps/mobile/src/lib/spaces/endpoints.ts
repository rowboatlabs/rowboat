// Where the phone's account lives (moved out of account.tsx on 2026-12-12, so
// modules with no React Native in them, such as the huddle's model calls, can
// be tested in Node).

/** The hosted deployment. Overridable for local Harbor dev. */
export const APEX_URL = process.env.EXPO_PUBLIC_SPACES_APEX ?? 'https://spaces.x.rowboatlabs.com';

/** Rowboat account API (rowboatx-backend) — owns the user record and billing, and the model and voice gateway. */
export const ACCOUNT_API_URL = process.env.EXPO_PUBLIC_ACCOUNT_API ?? 'https://api.x.rowboatlabs.com';
