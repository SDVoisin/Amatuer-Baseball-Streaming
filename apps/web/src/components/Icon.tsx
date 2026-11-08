/** A small set of line icons, drawn on a 24-unit grid with a 2-unit stroke in currentColor. */
const PATHS = {
  development: "M3 20h18M5 16l4-5 4 3 6-8M15 6h4v4",
  games: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  video: "M4 5h16v14H4zM10 9l5 3-5 3z",
  players: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 3.5a4 4 0 0 1 0 7.5M18 15c2.5.6 4 2.6 4 6",
  playlists: "M4 6h12M4 11h12M4 16h7M15 14v7l5-3.5z",
  manage: "M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6L6 18",
  signout: "M10 4H5v16h5M15 8l4 4-4 4M19 12H9",
  account: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.5 3.5-7 8-7s8 2.5 8 7",
  plus: "M12 5v14M5 12h14",
  testing: "M9 4h6v3H9zM7 5H5v16h14V5h-2M8 12h8M8 16h5",
  strength: "M3 10v4M6 7v10M18 7v10M21 10v4M6 12h12",
  trackman: "M12 21a9 9 0 1 1 9-9M12 16a4 4 0 1 1 4-4M12 12l7-7",
  discipline: "M7 4h10v12l-5 4-5-4z M7 9h10M12 4v12",
  upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
  chevron: "M9 6l6 6-6 6",
  league: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z",
  fields: "M12 3l9 9-9 9-9-9zM12 8v8M8 12h8",
  people: "M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20c0-3 2.5-5 6-5 1.5 0 2.8.4 3.8 1M12 20c0-3 1.8-5 4-5s6 2 6 5",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
