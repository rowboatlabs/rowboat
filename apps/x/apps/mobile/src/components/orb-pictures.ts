import type { ImageSource } from 'expo-image';

// The orb's still pictures, drawn by the desktop's shader (scripts/render-orb-pictures.mjs, 2026-12-12):
// by tint (spaces-client ORB_TINTS' order), theme and size. Metro needs each asset named, so they are listed.
// Regenerate this list and the pictures together.

type Pictures = { dark: { sm: ImageSource; lg: ImageSource }; light: { sm: ImageSource; lg: ImageSource } };

export const ORB_PICTURES: readonly Pictures[] = [
  { dark: { sm: require('@/assets/orbs/0-dark-sm.webp'), lg: require('@/assets/orbs/0-dark-lg.webp') }, light: { sm: require('@/assets/orbs/0-light-sm.webp'), lg: require('@/assets/orbs/0-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/1-dark-sm.webp'), lg: require('@/assets/orbs/1-dark-lg.webp') }, light: { sm: require('@/assets/orbs/1-light-sm.webp'), lg: require('@/assets/orbs/1-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/2-dark-sm.webp'), lg: require('@/assets/orbs/2-dark-lg.webp') }, light: { sm: require('@/assets/orbs/2-light-sm.webp'), lg: require('@/assets/orbs/2-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/3-dark-sm.webp'), lg: require('@/assets/orbs/3-dark-lg.webp') }, light: { sm: require('@/assets/orbs/3-light-sm.webp'), lg: require('@/assets/orbs/3-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/4-dark-sm.webp'), lg: require('@/assets/orbs/4-dark-lg.webp') }, light: { sm: require('@/assets/orbs/4-light-sm.webp'), lg: require('@/assets/orbs/4-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/5-dark-sm.webp'), lg: require('@/assets/orbs/5-dark-lg.webp') }, light: { sm: require('@/assets/orbs/5-light-sm.webp'), lg: require('@/assets/orbs/5-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/6-dark-sm.webp'), lg: require('@/assets/orbs/6-dark-lg.webp') }, light: { sm: require('@/assets/orbs/6-light-sm.webp'), lg: require('@/assets/orbs/6-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/7-dark-sm.webp'), lg: require('@/assets/orbs/7-dark-lg.webp') }, light: { sm: require('@/assets/orbs/7-light-sm.webp'), lg: require('@/assets/orbs/7-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/8-dark-sm.webp'), lg: require('@/assets/orbs/8-dark-lg.webp') }, light: { sm: require('@/assets/orbs/8-light-sm.webp'), lg: require('@/assets/orbs/8-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/9-dark-sm.webp'), lg: require('@/assets/orbs/9-dark-lg.webp') }, light: { sm: require('@/assets/orbs/9-light-sm.webp'), lg: require('@/assets/orbs/9-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/10-dark-sm.webp'), lg: require('@/assets/orbs/10-dark-lg.webp') }, light: { sm: require('@/assets/orbs/10-light-sm.webp'), lg: require('@/assets/orbs/10-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/11-dark-sm.webp'), lg: require('@/assets/orbs/11-dark-lg.webp') }, light: { sm: require('@/assets/orbs/11-light-sm.webp'), lg: require('@/assets/orbs/11-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/12-dark-sm.webp'), lg: require('@/assets/orbs/12-dark-lg.webp') }, light: { sm: require('@/assets/orbs/12-light-sm.webp'), lg: require('@/assets/orbs/12-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/13-dark-sm.webp'), lg: require('@/assets/orbs/13-dark-lg.webp') }, light: { sm: require('@/assets/orbs/13-light-sm.webp'), lg: require('@/assets/orbs/13-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/14-dark-sm.webp'), lg: require('@/assets/orbs/14-dark-lg.webp') }, light: { sm: require('@/assets/orbs/14-light-sm.webp'), lg: require('@/assets/orbs/14-light-lg.webp') } },
  { dark: { sm: require('@/assets/orbs/15-dark-sm.webp'), lg: require('@/assets/orbs/15-dark-lg.webp') }, light: { sm: require('@/assets/orbs/15-light-sm.webp'), lg: require('@/assets/orbs/15-light-lg.webp') } },
];
