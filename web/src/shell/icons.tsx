const paths = {
  home: <path d="M3 9 L10 3 L17 9 V17 H3 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />,
  work: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6 8 H14 M6 12 H11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  risks: <path d="M3 16 C6 9 9 13 11 7 C12.5 3 15 5 17 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  controls: <path d="M10 3 L16 5.5 V10 C16 13.5 13 16 10 17 C7 16 4 13.5 4 10 V5.5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />,
  compliance: (
    <>
      <path d="M5 3 H12 L15 6 V17 H5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M8 11 L9.6 12.6 L12.5 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  events: (
    <>
      <path d="M10 3 L17.5 16 H2.5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10 8 V11.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  reports: <path d="M4 16 V10 M8 16 V6 M12 16 V9 M16 16 V4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  admin: (
    <>
      <circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 2.5 V5 M10 15 V17.5 M2.5 10 H5 M15 10 H17.5 M4.7 4.7 L6.5 6.5 M13.5 13.5 L15.3 15.3 M4.7 15.3 L6.5 13.5 M13.5 6.5 L15.3 4.7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M13 13 L17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  bell: (
    <>
      <path d="M5 13 V9 C5 6 7.2 4 10 4 C12.8 4 15 6 15 9 V13 L16.5 15 H3.5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M8.3 17 C8.7 17.8 9.3 18.2 10 18.2 C10.7 18.2 11.3 17.8 11.7 17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  menu: <path d="M3 6 H17 M3 10 H17 M3 14 H17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}

export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
      <circle cx="13" cy="13" r="11" fill="none" stroke="var(--accent)" strokeWidth="1.4" />
      <path d="M4 16 C9 10 14 18 22 9" fill="none" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
