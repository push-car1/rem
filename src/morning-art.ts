// Inline vector art: no font, image, chart or icon requests when opened offline.
export const horizon = `<svg class="sky" aria-hidden="true" viewBox="0 0 720 400" preserveAspectRatio="xMaxYMax slice">
<defs>
 <linearGradient id="dawn" x2="0.23" y2="1"><stop stop-color="#101632"/><stop offset=".4" stop-color="#4e478c"/><stop offset=".65" stop-color="#b873a0"/><stop offset=".82" stop-color="#ff9576"/><stop offset="1" stop-color="#ffc289"/></linearGradient>
 <linearGradient id="fade"><stop stop-color="#101632"/><stop offset="1" stop-color="#101632" stop-opacity="0"/></linearGradient>
 <linearGradient id="sun" x2="0" y2="1"><stop stop-color="#fff8cd"/><stop offset="1" stop-color="#ffb864"/></linearGradient>
 <radialGradient id="glow"><stop stop-color="#ffb873"/><stop offset="1" stop-color="#ffb873" stop-opacity="0"/></radialGradient>
 <path id="star" d="M0-7 1.4-1.4 7 0 1.4 1.4 0 7 -1.4 1.4 -7 0 -1.4-1.4Z"/>
 <path id="pine" d="M0 0 -1-9H-7L-3-17H-6L-2-26H-4L0-38 4-26H2L6-17H3L7-9H1L1 0Z"/>
</defs>
<path fill="url(#dawn)" d="M0 0H720V400H0Z"/>
<g fill="#fff5c3">${Array.from({ length: 39 }, (_, i) => `<circle cx="${(i * 211) % 710}" cy="${(i * i * 7 + 29) % 181}" r="${i % 3 === 0 ? 1.6 : 0.85}"/>`).join("")}<use href="#star" x="203" y="67"/><use href="#star" x="449" y="85"/><use href="#star" x="641" y="112"/><use href="#star" x="251" y="165"/>
<path d="M352 58a26 26 0 1 0 26 40 30 30 0 0 1-26-40Z"/></g>
<circle cx="503" cy="283" r="171" fill="url(#glow)"/>
<circle cx="503" cy="283" r="98" fill="url(#sun)"/>
<g fill="none" stroke="#ffe9be" stroke-width="1" opacity=".5"><circle cx="503" cy="283" r="118"/><circle cx="503" cy="283" r="137" stroke-dasharray="2 6"/><path d="M589 50 500 95M286 195h82m-40 8h67m192 11h94m-122 7h64"/></g>
<path fill="#845786" d="m0 320 207-128 77 45 52-11 101 60 49-9 39 10 100-57 12 7 83-47v210H0Z"/>
<path fill="#453d77" d="m0 320 210-93 52 42 49-8 52 14 89 42 43 4 65-20 110-55 50 21v133H0Z"/>
<path fill="#2d2959" d="M0 216Q150 224 297 301L430 336 508 339 609 318 720 274V400H0Z"/>
<path fill="#131b3c" d="M0 234Q201 274 342 345T720 299V400H0Z"/>
<g fill="#131b3c">${Array.from({ length: 35 }, (_, i) => `<use href="#pine" transform="translate(${385 + i * 10} ${369 - Math.max(0, i - 15) ** 2 * 0.174}) scale(${0.45 + (i % 7) * 0.11})"/>`).join("")}</g>
<g transform="translate(600 277) rotate(-12)" fill="#161938" stroke="#161938" stroke-width="5" stroke-linejoin="round"><path d="m0 0 -32 68m32-68 23 62M0 0v61"/><path d="M-53-16 30-7V7L-53 16Z"/><path d="M-54-20v40M31 0h15"/><circle r="6" fill="#ffba80"/></g>
<path fill="url(#fade)" d="M0 0H370V400H0Z"/></svg>`;

// Each panel has a different tool silhouette and sky color, not invented dialogue.
const props = [
  '<path d="M8 41h65v43H8zM8 42V30h24l7 10"/><circle cx="62" cy="39" r="21"/><path d="m77 54 17 18M20 61h20M20 70h16"/>',
  '<path d="M41 71c0-15-19-20-19-38a28 28 0 0 1 56 0c0 18-19 23-19 38ZM40 80h20M45 89h10M50 70V49l-9-12m9 12 9-12M7 19l5 3m76 0 5-3M7 52l6-3m74 0 6 3"/>',
  '<path d="M34 9h32M40 10v30L13 80q-4 9 6 9h62q10 0 6-9L60 40V10M29 59q10-6 21 0t21 0"/><circle cx="42" cy="72" r="3"/><circle cx="60" cy="77" r="4"/><circle cx="73" cy="32" r="4"/>',
  '<g transform="rotate(-35 50 50)"><rect x="6" y="30" width="88" height="40" rx="18"/><path d="M33 30v40m34-40v40M42 50h16m-8-8v16M19 45v1m5 8v1m53-10v1m5 8v1"/></g>',
  '<path d="M50 7Q68 21 85 22v25q0 22-35 45Q15 69 15 47V22Q32 21 50 7Z"/><path d="m32 47 13 14 25-28"/>',
  '<path d="M18 10h57v79L65 81l-9 8-10-8-9 8-9-8-10 8Z"/><path d="M31 26h30M31 38h23M31 50h15M57 66l5-14 24-24 9 9-24 24Z"/>',
];
export function illustration(i: number) {
  return `<svg viewBox="0 0 180 110" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="3"><path d="M16 32 37 42M8 48l24 3M156 78l12 8M147 86l6 10M140 27l13-13m-7 21 21-10"/></g><g transform="translate(40 6) rotate(-6 50 50)" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="#fff3cd">${props[i]}</g></svg>`;
}
