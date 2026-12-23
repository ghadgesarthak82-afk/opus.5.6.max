import type { ReactNode } from 'react';

const I = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const PauseIcon = () => <I><path d="M8 5v14M16 5v14" /></I>;
export const CameraIcon = () => <I><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></I>;
export const SoundIcon = ({ off }: { off: boolean }) => (
  <I><path d="M4 9.5v5h3.5L12 18.500V5.500L7.500 9.500z" />{off ? <path d="m16 9.500 5 5m0-5-5 5" /> : <path d="M15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" />}</I>
);
export const LeftIcon = () => <I><path d="m14.500 5-7 7 7 7" /></I>;
export const RightIcon = () => <I><path d="m9.500 5 7 7-7 7" /></I>;
