import { readFile, writeFile } from "node:fs/promises";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderProfileCard } from "../src/features/sessions/discord/profile-card.js";
import { profileCardModel } from "../src/features/sessions/discord/profile-view.js";

/**
 * Redraws the README hero: a real `/profile` card, filled with made-up data,
 * inside the layout in `assets/readme/source/hero-layout.svg`. Run it from the
 * repository root with `npx tsx scripts/render-readme-hero.ts` after the card
 * or the layout changes.
 */

const LAYOUT = "assets/readme/source/hero-layout.svg";
const OUTPUT = "assets/readme/hero.png";

/** Where the layout reserves room for the card, in the SVG's own units (`#card`). */
const CARD = { x: 100, y: 248, width: 1000, height: 1000 * (616 / 1200) } as const;
/** Pixels per SVG unit: the card lands at its native 1200 pixels, so it stays sharp. */
const SCALE = 1.2;

const HOUR_MS = 3_600_000;
const now = new Date("2026-12-15T18:00:00Z");
const awardedAt = new Date("2026-12-01T01:00:00Z");

const card = await renderProfileCard(profileCardModel({
  // A space is not allowed in a Roblox username, so this cannot name a real player.
  robloxUsername: "Sample Surfer",
  rank: { name: "Lift Surfer", number: 6 },
  avatar: null,
  stats: {
    yearMs: 214 * HOUR_MS,
    monthMs: 18 * HOUR_MS,
    shifts: 163,
    averageMs: 1.3 * HOUR_MS,
    lastShiftEndedAt: null,
    onShift: true,
  },
  standing: {
    activeMs: 312 * HOUR_MS,
    firstTrackedAt: new Date("2025-10-04T12:00:00Z"),
    awards: [
      { badge: "hours-10", period: "", awardedAt },
      { badge: "hours-50", period: "", awardedAt },
      { badge: "hours-150", period: "", awardedAt },
      { badge: "monthly-first", period: "2026-08", awardedAt },
      { badge: "monthly-top3", period: "2026-06", awardedAt },
      { badge: "monthly-top3", period: "2026-08", awardedAt },
      { badge: "monthly-top3", period: "2026-11", awardedAt },
      { badge: "veteran", period: "", awardedAt },
    ],
  },
  now,
  timezone: "Europe/Tallinn",
}));

// Rendering the card registered the Nunito faces the layout's text uses.
const layout = await loadImage(await readFile(LAYOUT));
const canvas = createCanvas(layout.width * SCALE, layout.height * SCALE);
const ctx = canvas.getContext("2d");
ctx.scale(SCALE, SCALE);
ctx.drawImage(layout, 0, 0);
ctx.drawImage(await loadImage(card), CARD.x, CARD.y, CARD.width, CARD.height);
await writeFile(OUTPUT, await canvas.encode("png"));
