import React from 'react';
import {
  BRAND_NAME,
  BUY_BLURB,
  BUY_LABEL,
  BUY_URL,
  DOCS_URL,
  DOWNLOAD_BLURB,
  DOWNLOAD_LABEL,
  DOWNLOAD_URL,
  PRIVACY_URL,
  SHOP_LABEL,
  SITE_URL,
  SUPPORT_URL,
  TAGLINE,
  TERMS_URL,
} from '../siteLinks';

/*
  The links back out to Companion Intelligence: the logo in the header, the Buy and
  Download callouts, and the site menu. Destinations and wording live in `../siteLinks`;
  this file is only how they look.

  All of them are real <a href> elements that navigate in the SAME tab. This page is a
  visitor's route into the rest of the product, not a popup over it, so none opens a new
  window — which also means none needs `rel="noopener"`. Anything added here later that
  does set `target="_blank"` must bring `rel="noopener"` with it.

  Every link is keyboard-reachable and carries the one shared focus ring below. The ring is
  `focus-visible`, so a mouse click does not leave a halo on a button the pointer just
  used, but Tab always shows where focus is — including against the busy splat behind the
  HUD, which is why it is an outline (drawn outside the box, 2px, a colour that holds
  against #041620) and not a border colour that would vanish into it.
*/
const FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400';

/**
 * `pointer-events` is INHERITED, and the overlay these links live in (App.tsx) is
 * `pointer-events-none` so the empty space still orbits the model behind it. Anything in
 * that overlay that has to be clicked re-enables pointer events itself; the callouts
 * forgot to, in the empty-state hero, and rendered as buttons that took focus and a Tab
 * ring but swallowed every mouse click (the pointer fell through to the 3D scene). The
 * callouts therefore claim their own events wherever they are placed, rather than relying
 * on whichever ancestor they happen to sit under — `SiteLinks.test.tsx` pins it.
 */
const INTERACTIVE = 'pointer-events-auto';

/** The one highlighted call to action: accent green #069B5B, white at weight 600. */
const PRIMARY_LINK = `inline-flex items-center justify-center rounded bg-cta px-3 py-2 text-center text-sm font-semibold leading-tight text-white transition-colors hover:bg-cta-hover ${FOCUS}`;

/** The quieter sibling: same size so the pair reads as a pair, no fill. */
const SECONDARY_LINK = `inline-flex items-center justify-center rounded border border-gray-600 bg-gray-800 px-3 py-2 text-center text-sm font-medium leading-tight text-gray-100 transition-colors hover:border-gray-500 hover:bg-gray-700 ${FOCUS}`;

/**
 * The Companion Intelligence logo, linking to the main site.
 *
 * The CI-Common white lockup (mark + wordmark, white on the dark ground), which is the brand's own file
 * rather than a re-typeset name. The image carries no `alt` of its own: the link's
 * accessible name is the aria-label, so a screen reader hears "Companion Intelligence
 * home, link" once instead of the name twice.
 *
 * Width and height are attributes as well as classes so the box is reserved before the
 * SVG arrives — the header does not move when the logo loads.
 */
export const BrandLink: React.FC = () => (
  <a
    href={SITE_URL}
    aria-label={`${BRAND_NAME} home`}
    title={`${BRAND_NAME} — ci.computer`}
    className={`${INTERACTIVE} inline-flex w-fit rounded ${FOCUS}`}
  >
    <img
      src={`${process.env.PUBLIC_URL}/ci-logo-white-banner.svg`}
      alt=""
      width={113}
      height={36}
      draggable={false}
      className="h-9 w-auto"
    />
  </a>
);

interface CalloutsProps {
  /**
   * `card` sits inside the 448px first-run card; `hero` sits under the empty-state
   * steps. Only spacing differs. The blurbs drop out below `sm` in both: on a 360x640
   * phone the card has to fit the address field, the presets and a Connect button, and
   * the two buttons are what matters there.
   */
  variant?: 'card' | 'hero';
}

/**
 * "Buy Companion Core" and "Download Companion", side by side, under the brand tagline.
 *
 * Rendered where a visitor with no server yet is already looking — the first-run card
 * and the empty-state hero — rather than only in the footer, because a footer is where a
 * purchase link goes to be ignored.
 */
export const CompanionCallouts: React.FC<CalloutsProps> = ({ variant = 'card' }) => (
  <section
    aria-label={BRAND_NAME}
    className={
      variant === 'hero'
        ? `${INTERACTIVE} mt-8 hidden max-w-md border-t border-gray-800 pt-5 text-left sm:block`
        : INTERACTIVE
    }
  >
    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-primary-200">{TAGLINE}</p>
    <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
      <a href={BUY_URL} className={PRIMARY_LINK}>
        {BUY_LABEL}
      </a>
      <a href={DOWNLOAD_URL} className={SECONDARY_LINK}>
        {DOWNLOAD_LABEL}
      </a>
      <p className="hidden text-xs leading-snug text-gray-400 sm:block">{BUY_BLURB}</p>
      <p className="hidden text-xs leading-snug text-gray-400 sm:block">{DOWNLOAD_BLURB}</p>
    </div>
  </section>
);

const MENU_LINK = `inline-flex min-h-[32px] items-center rounded px-2 text-[13px] text-gray-400 no-underline transition-colors hover:text-gray-100 hover:underline hover:decoration-1 hover:underline-offset-4 ${FOCUS}`;

/**
 * Whether Google Analytics is on this build. The tag is injected at build time only when
 * a measurement ID was supplied (scripts/postbuild.mjs), and its init script runs before
 * React, so `dataLayer` existing is exactly "analytics is on" — with no flag to carry
 * from the build into the bundle, and nothing to disagree with what the page really does.
 */
function analyticsOn(): boolean {
  try {
    return typeof window !== 'undefined' && Array.isArray((window as { dataLayer?: unknown }).dataLayer);
  } catch {
    return false;
  }
}

export const SiteMenuLinks: React.FC = () => (
  <div>
    <nav
      aria-label={`${BRAND_NAME} links`}
      className="pointer-events-auto grid grid-cols-2 border-t border-gray-700 pt-1"
    >
      <a href={SITE_URL} className={MENU_LINK}>
        {BRAND_NAME}
      </a>
      {/* Core, then Download: the same order as the callouts, so the pair never swaps. */}
      <a href={BUY_URL} className={MENU_LINK}>
        {SHOP_LABEL}
      </a>
      <a href={DOWNLOAD_URL} className={MENU_LINK}>
        {DOWNLOAD_LABEL}
      </a>
      <a href={DOCS_URL} className={MENU_LINK}>
        Docs
      </a>
      <a href={SUPPORT_URL} className={MENU_LINK}>
        Support
      </a>
      <a href={PRIVACY_URL} className={MENU_LINK}>
        Privacy
      </a>
      <a href={TERMS_URL} className={MENU_LINK}>
        Terms
      </a>
    </nav>
    {analyticsOn() && (
      <p className="mt-2 px-2 text-[11px] leading-snug text-gray-400">
        Page views are counted with Google Analytics. Your photos and server address are never
        sent.
      </p>
    )}
  </div>
);
