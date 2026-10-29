import badge from "../assets/badge.webp";
import monogram from "../assets/monogram.png";

/** The "Di" monogram, on its white tile, for the header next to the name. */
export function BrandMark() {
  return <img className="brand-mark" src={monogram} alt="" width={34} height={34} />;
}

/** The full Diamond Insights Baseball Scouting badge. White and red: for the green board only. */
export function BrandBadge() {
  return <img className="brand-badge" src={badge} alt="Diamond Insights Baseball Scouting" width={380} height={240} />;
}
