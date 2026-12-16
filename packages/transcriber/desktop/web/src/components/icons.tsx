import type { ReactNode } from 'react'

const paths = {
  plus: <path d="M12 5v14M5 12h14" />,
  play: <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none" />,
  stop: <><circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></>,
  sweep: <><circle cx="12" cy="12" r="9" /><path d="M8.5 12.5l2.5 2.5 4.5-5.5" /></>,
  gear: <><path d="M10.34 5.30L10.70 2.89L13.30 2.89L13.66 5.30L15.56 6.09L17.52 4.64L19.36 6.48L17.91 8.44L18.70 10.34L21.11 10.70L21.11 13.30L18.70 13.66L17.91 15.56L19.36 17.52L17.52 19.36L15.56 17.91L13.66 18.70L13.30 21.11L10.70 21.11L10.34 18.70L8.44 17.91L6.48 19.36L4.64 17.52L6.09 15.56L5.30 13.66L2.89 13.30L2.89 10.70L5.30 10.34L6.09 8.44L4.64 6.48L6.48 4.64L8.44 6.09z" strokeLinejoin="round" /><circle cx="12" cy="12" r="2.8" /></>,
  more: <><circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none" /></>,
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  retry: <><path d="M19 12a7 7 0 1 1-2.2-5.1" /><path d="M19 4.5v4h-4" /></>,
  folder: <path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2 2h7.4a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  file: <><path d="M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z" /><path d="M14 3.5v4h4" /></>,
  wave: <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3" />,
  done: <><circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" /><path d="M8 12.5l2.6 2.6L16 9.5" stroke="var(--surface-solid)" /></>,
  warning: <><path d="M12 4l9 15.5H3z" fill="currentColor" stroke="none" /><path d="M12 10v4M12 16.6v.4" stroke="var(--surface-solid)" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></>,
  waiting: <circle cx="12" cy="12" r="8.5" strokeDasharray="2 3.4" />,
  up: <path d="M12 19V6M6.5 11.5L12 6l5.5 5.5" />,
} satisfies Record<string, ReactNode>
export type IconName = keyof typeof paths

/** Decorative: the control or row it sits in carries the name. */
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>
}
export const Spinner = () => <span className="spinner" aria-hidden="true" />
