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
  vendors: <path d="M3 8 L10 4 L17 8 V16 H3 Z M8 16 V11 H12 V16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  continuity: <path d="M4 10 A6 6 0 0 1 14.5 6 L16 4.5 V9 H11.5 L13 7.5 A4 4 0 1 0 14 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  cyber: <path d="M6.5 9 V7 A3.5 3.5 0 0 1 13.5 7 V9 M5 9 H15 V16.5 H5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  audit: <path d="M3 16.5 H17 M5 16.5 V9 M8.3 16.5 V9 M11.7 16.5 V9 M15 16.5 V9 M2.5 9 L10 4 L17.5 9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  policies: <path d="M5.5 3 H14.5 V17 H5.5 Z M8 7 H12 M8 10 H12 M8 13 H10.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  quant: <path d="M3 15.5 C6 15.5 7 5.5 10 5.5 C13 5.5 13.5 12 17 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  regulatory: <path d="M4 3.5 H16 V6.5 H4 Z M5.5 6.5 V16.5 M14.5 6.5 V16.5 M10 6.5 V16.5 M3.5 16.5 H16.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  aiGovernance: <path d="M7.5 3.5 H12.5 V6.5 H7.5 Z M4.5 6.5 H15.5 V16.5 H4.5 Z M8 11 H8.01 M12 11 H12.01 M8 14 H12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  projects: <path d="M3 5.5 H8.5 L10 7 H17 V16 H3 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  esg: <path d="M10 16.5 C6 15 4 11.5 4 7.5 C7.5 7.5 10 9.5 10 12.5 C10 9.5 12.5 7.5 16 7.5 C16 11.5 14 15 10 16.5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  collapse: <path d="M12.5 5 L7.5 10 L12.5 15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  expand: <path d="M7.5 5 L12.5 10 L7.5 15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  people: <path d="M7.5 9.5 A3 3 0 1 0 7.5 3.5 A3 3 0 1 0 7.5 9.5 Z M2 16.5 A5.5 5.5 0 0 1 13 16.5 M13 4 A3 3 0 0 1 13 9.5 M14.5 12 A4.5 4.5 0 0 1 18 16.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  roles: <path d="M6.5 9 V6.5 A3.5 3.5 0 0 1 13.5 6.5 V9 M4.5 9 H15.5 V16.5 H4.5 Z M10 12 V13.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  signin: <path d="M11.5 3.5 H16 V16.5 H11.5 M8 6.5 L11.5 10 L8 13.5 M11.5 10 H3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  org: <path d="M8 2.5 H12 V6 H8 Z M3 14 H7 V17.5 H3 Z M13 14 H17 V17.5 H13 Z M10 6 V10 M5 14 V11.5 H15 V14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  objectives: <path d="M10 17.5 A7.5 7.5 0 1 0 10 2.5 A7.5 7.5 0 1 0 10 17.5 Z M10 13.5 A3.5 3.5 0 1 0 10 6.5 A3.5 3.5 0 1 0 10 13.5 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  categories: <path d="M3.5 3.5 H9 V9 H3.5 Z M11 3.5 H16.5 V9 H11 Z M3.5 11 H9 V16.5 H3.5 Z M11 11 H16.5 V16.5 H11 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  scoring: <path d="M3.5 3.5 V16.5 H16.5 M7 13 V10 M10.5 13 V7 M14 13 V8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  fields: <path d="M3.5 5 H16.5 M3.5 10 H12 M3.5 15 H9 M14.5 12.5 V17.5 M12 15 H17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  workflows: <path d="M4 4 H8.5 V8.5 H4 Z M11.5 11.5 H16 V16 H11.5 Z M6.25 8.5 V12 A1.75 1.75 0 0 0 8 13.75 H11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  integrations: <path d="M7.5 6 V2.5 M12.5 6 V2.5 M5.5 6 H14.5 V9.5 A4.5 4.5 0 0 1 5.5 9.5 Z M10 14 V17.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  security: <path d="M10 2.5 L16 5 V9.5 C16 13.5 13.2 16 10 17 C6.8 16 4 13.5 4 9.5 V5 Z M7.5 10 L9.2 11.7 L12.5 8.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  data: <path d="M3.5 5 C3.5 3.6 6.4 2.5 10 2.5 C13.6 2.5 16.5 3.6 16.5 5 V15 C16.5 16.4 13.6 17.5 10 17.5 C6.4 17.5 3.5 16.4 3.5 15 Z M3.5 5 C3.5 6.4 6.4 7.5 10 7.5 C13.6 7.5 16.5 6.4 16.5 5 M3.5 10 C3.5 11.4 6.4 12.5 10 12.5 C13.6 12.5 16.5 11.4 16.5 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  ai: <path d="M9 3 L10.6 7.4 L15 9 L10.6 10.6 L9 15 L7.4 10.6 L3 9 L7.4 7.4 Z M15 13 L15.8 14.7 L17.5 15.5 L15.8 16.3 L15 18 L14.2 16.3 L12.5 15.5 L14.2 14.7 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  keys: <path d="M11.5 8.5 A3.5 3.5 0 1 0 10.5 11 L16.5 17 M14 14.5 L15.75 12.75" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  promote: <path d="M10 16.5 V6 M5.5 10.5 L10 6 L14.5 10.5 M4 3.5 H16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  chevron: <path d="M7.5 5 L12.5 10 L7.5 15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  info: <path d="M10 17.5 A7.5 7.5 0 1 0 10 2.5 A7.5 7.5 0 1 0 10 17.5 Z M10 9 V14 M10 6 V6.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  filter: <path d="M3.5 5 H16.5 M6 10 H14 M8.5 15 H11.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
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
