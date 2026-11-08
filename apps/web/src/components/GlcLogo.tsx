/**
 * The Great Lake Canadians logo: the two-tone maple leaf over the home-plate shield with GLC.
 * Drawn as SVG so it stays sharp at any size. tone="light" puts white letters on dark chrome;
 * tone="dark" puts near-black letters on light paper. mark="shield" drops the leaf for small spots.
 */
const LEAF_DEEP = "M490 32 403 180 345 160 490 305ZM305 160 490 338 490 485 322 318ZM258 290 480 514 275 514ZM92 338 213 353 235 310 250 488ZM77 362 236 514 108 514 105 490Z";
const LEAF_BRIGHT = "M515 305 660 160 602 180 515 32ZM683 318 515 485 515 338 700 160ZM730 514 525 514 747 290ZM755 488 770 310 792 353 913 338ZM900 490 897 514 769 514 928 362Z";
const SHIELD = "M90 555 917 555 917 968 504 1275 90 968Z";
const LETTERS = "M146 607 398 607 398 695 237 695 237 866 310 922 310 845 269 845 269 755 399 755 399 1118 146 925ZM446 607 531 607 531 1050 623 977 623 1110 503 1206 446 1152ZM653 607 862 607 862 695 738 695 738 905 862 803 862 922 653 1087Z";

export function GlcLogo({
  tone = "light",
  mark = "full",
  className,
  title = "Great Lake Canadians",
}: {
  tone?: "light" | "dark";
  mark?: "full" | "shield";
  className?: string;
  title?: string;
}) {
  const letters = tone === "light" ? "#f4f4f5" : "#1c1a1b";
  const box = mark === "full" ? "66 22 876 1270" : "70 535 868 760";
  return (
    <svg className={className} viewBox={box} role="img" aria-label={title} strokeLinejoin="round">
      {mark === "full" && (
        <>
          <path fill="var(--leaf-deep, #8e1621)" d={LEAF_DEEP} />
          <path fill="var(--leaf-bright, #e01e2f)" d={LEAF_BRIGHT} />
        </>
      )}
      <path fill="none" stroke="var(--leaf-bright, #e01e2f)" strokeWidth={mark === "full" ? 26 : 40} d={SHIELD} />
      <path fill={letters} stroke={letters} strokeWidth="6" d={LETTERS} />
    </svg>
  );
}
