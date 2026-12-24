// The lake is drawn once. The views below use small windows onto the same
// artwork; every colour belongs to the active reading theme.
const paint = (d, ink, opacity = 1) =>
  `<path d="${d}" fill="var(--${ink})" opacity="${opacity}"/>`;
const stroke = (d, ink, weight = 1, opacity = 1) =>
  `<path d="${d}" fill="none" stroke="var(--${ink})" stroke-width="${weight}" opacity="${opacity}"/>`;
const disc = (x, y, r, ink, opacity = 1) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="var(--${ink})" opacity="${opacity}"/>`;

// Seeded, so a theme change, a resize or a new search never moves a tree.
function marks(count, seed, draw) {
  const pick = max => {
    seed = (seed * 16807) % 2147483647;
    return Math.floor(seed / 2147483647 * max);
  };
  return Array.from({ length: count }, (_, i) => draw(pick, i)).join("");
}

function water(x, y, width, depth, n, ink, opacity) {
  const lines = marks(n, n + width, random => {
    const offset = random(depth);
    const length = 2 + random(5 + width / 16);
    return `M${x + random(width - length)} ${y + offset}q${length / 2} -.7 ${length} 0`;
  });
  return stroke(lines, ink, 0.85, opacity);
}

function pines(x, y, width, height, n, ink, slope = 0) {
  return paint(marks(n, x + y, rand => {
    const offset = rand(width), h = Math.max(4, height - rand(height * 0.8));
    const a = x + offset, b = y + Math.round(offset * slope);
    const w = Math.max(1, Math.round(h * .17));
    const peak = b - h;
    const branches = [0.3, 0.5, 0.68, 0.84, 1];
    const side = sign => branches.map(scale => {
      const edge = Math.round(scale * w);
      const level = peak + Math.round(scale * h);
      return `L${a + sign * edge} ${level}l${-sign * Math.ceil(edge * .62)} -1`;
    }).join("");
    return `M${a} ${peak}${side(1)}L${a} ${b}M${a} ${peak}${side(-1)}L${a} ${b}Z`;
  }), ink);
}

const sun = (x, y, r) =>
  disc(x, y, r * 1.36, "sun", .09) + disc(x, y, r * 1.14, "sun", .13) + disc(x, y, r, "sun");

const stars = `<g class="lake-stars">${marks(72, 821, (rand, i) => {
  const x = rand(676), y = rand(91);
  return i % 11 ? disc(x, y, .45 + rand(3) * .22, "glint", .74)
    : paint(`M${x} ${y}l.65 2.4 2.35.6-2.35.6-.65 2.4-.65-2.4-2.35-.6 2.35-.6Z`, "glint");
})}</g>`;

const sail = `
  <path fill="#fff9eb" d="M0 0l-15 4L0-32Z"/>
  ${paint("M2 -25Q12 -12 13 1L2 0Z", "signal")}
  ${paint("M-18 5Q-3 3 17 2L12 8H-12Z", "deep")}
  ${stroke("M1 -33V5", "deep", .8)}
  ${stroke("M-11 11H12M-6 14H4M1 18H9", "middle", 1.8, .62)}`;

// A tapered enamel tower on the headland.
const beacon = `
  <g transform="translate(517 48)">
    <path fill="url(#lake-beam)" class="light-beam" d="M0 4L-235 28V98L0 10Z"/>
    ${stroke("M0 -15V-7M-13 15V8H13V15M-10 9V15M-6 9V15M-2 9V15M2 9V15M6 9V15M10 9V15", "deep", 1.15)}
    ${paint("M-8 17H8L16 81H-16Z", "porcelain")}
    ${paint("M2 17H8L16 81H3Z", "fold")}
    ${paint("M-8 17H8L9.2 27H-9.2ZM-12.8 55H12.8L14 65H-14Z", "signal")}
    ${paint("M-15 13H15L13 17H-13ZM-10-1H10V1H-10Z", "deep")}
    <path d="M-7 1H7V13H-7Z" fill="#ffd887"/>
    ${stroke("M-7 1V13M7 1V13M-3 1V13M3 1V13M-2 33v4M-2 45v4M-3 80V72h5V80", "deep", 1.8)}
    ${paint("M0 -9L11 0H-11Z", "signal")}
    ${disc(0,-9,1.8,"deep")}
    ${paint("M-15 65H-49V81H-15Z", "porcelain")}
    ${paint("M-54 67L-46 57H-17L-10 67Z", "signal")}
    ${paint("M-49 67H-38V81H-49ZM-33 70h4v5h-4ZM-24 70h4v5h-4Z", "fold")}
    ${stroke("M-41 57V53M-39 57V53", "deep", 2)}
  </g>`;

const grain = `<rect width="100%" height="100%" fill="url(#lake-print)" opacity=".11"/>`;

const headland = `
  <rect width="680" height="210" fill="url(#lake-sky)"/>
  ${stars}
  ${paint("M437 64q11-3 20-3 9-8 24-6 9-4 20 1 2-4 14-3 9-8 21-6 6-8 25-7 8 0 12 5 12-2 22 7 10-2 24 6l39 5Z", "glint", .24)}
  ${stroke("M453 68h96m12-1h33m-143 5h7m19-2h21M295 90h82m-56 4h22m-48-9h25", "glint",1,.68)}
  ${sun(345, 57, 29)}
  ${paint("M137 70l103-7 20-1 25 2 57 1-32 3-29 1-30 4ZM300 86l39-3 47 2 33-4 66 3-56 2-16 3-57-1ZM523 35l72-4 19 1 50-4 16 1v6Z", "glint", .52)}
  ${paint("M0 91L87 78 131 98 172 83 199 93 225 80 249 88 279 105 295 101 339 117 388 101 401 99 429 86 462 105 517 91 589 67 622 80 680 52V148H0Z", "haze")}
  ${paint("M34 126L120 77 166 104 211 97 249 113 283 115 331 132 352 127 394 116 425 118 456 95 490 107 562 78 579 83 616 66 651 55 680 36V151H0Z", "far")}
  ${paint("M111 142L183 119 239 125 298 143 381 137 425 119 469 130 535 108 571 103 606 90 647 80 680 59V158H0Z", "middle", .77)}
  <rect y="111" width="680" height="40" fill="url(#lake-air)"/>
  <rect y="150" width="680" height="60" fill="url(#lake-water)"/>
  ${water(80,150,600,60,205,"glint",.48)}
  ${water(154,159,526,51,144,"middle",.45)}
  ${water(316,150,62,58,45,"sun",.92)}
  ${paint("M367 163L402 154 433 153 466 139 529 134 597 99 630 102 680 76V168L642 173Z", "ridge")}
  ${pines(565,128,118,31,52,"ridge",-.39)}
  ${beacon}
  ${pines(449,135,30,15,13,"deep",-.22)}
  ${pines(537,129,56,30,26,"deep",-.12)}
  ${paint("M393 169L415 163 425 158 438 157 439 146 447 141 450 132 475 126 537 124 554 121 581 117 614 121 680 88V176L610 174 569 169 451 172Z", "deep")}
  ${paint("M417 164L435 157 448 135 478 128 506 129 481 134 469 149 452 157 441 166ZM471 164L488 143 517 130 491 151 486 163ZM512 157L531 136 554 127 528 151Z", "ridge")}
  ${stroke("M430 162l17-11 8-17 20-4M455 151l7-14 19-5M475 152l9-15 19-6M486 151l15-13M511 158l20-20M528 156l16-18M405 170l68-1", "haze",1,.56)}
  ${pines(597,128,93,57,38,"deep",-.24)}
  ${paint("M427 174L604 173 555 178 523 177 487 181 503 177ZM532 182l70-3 30 6-30-2ZM353 175l13-6 13 1 6 5Z", "deep", .78)}
  ${water(403,173,277,31,95,"deep",.56)}
  ${water(455,181,215,27,55,"glint",.78)}
  ${grain}
  ${stroke("M248 77q6-2 10 4 2-6 9-8M268 55q5 1 8 5 4-6 11-6M285 72q6 1 7 4 3-5 7-5", "deep",1.5)}
`;

const inlet = `
  ${sun(151, 63, 20)}
  ${paint("M0 44L33 62 42 59 79 75 93 73 140 97 168 89 191 79 206 81 240 67V112H0Z", "haze")}
  ${paint("M0 66L30 73 72 95 85 90 103 101 132 106 169 104 180 101 213 83 224 86 240 76V112H0Z", "far")}
  ${paint("M0 112V85Q33 88 62 102L120 113Z M153 113l44-12 12-1 31-10v24Z", "middle")}
  <rect width="240" height="64" y="112" fill="url(#lake-shallows)"/>
  ${water(3,112,236,54,120,"glint",.8)}
  ${water(0,114,239,46,53,"middle",.58)}
  ${water(126,114,43,41,26,"sun",.85)}
  ${pines(1,98,73,36,37,"ridge",.34)}
  ${paint("M0 92L26 98 41 103 69 114 91 117 97 122H0Z", "ridge")}
  ${pines(0,121,38,52,14,"deep",.14)}
  ${paint("M0 114L33 119 66 126 72 130 0 131ZM240 137l-28-3-20 6-15 1 63 3Z", "deep")}
  ${stroke("M0 138l42 1m-30-5h43m20-9h20m-80 23h11m167 1h35m-19-3h31", "ridge",1.4,.65)}
  <g transform="translate(159 129) scale(.84)">${sail}</g>
  ${stroke("M88 46q4-2 8 2 2-5 8-6M107 57q3 0 5 3 3-5 7-4", "ridge",1.4)}
`;

const pond = `
  ${disc(130,81,72,"haze",.38)}
  ${paint("M41 105L76 82 104 98 121 95 143 102 178 80 199 93 216 92 238 109Z", "far", .62)}
  ${paint("M17 112L39 102 49 104 68 99 108 111 161 111 200 101 211 103 246 113Z", "middle",.6)}
  ${water(18,110,223,34,69,"middle",.65)}
  ${water(59,127,141,27,25,"far", .8)}
  ${stroke("M37 118h78m55 2h48m-113 20h49M78 134h16M143 128h33", "ridge",1,.72)}
`;

// A channel marker. Only its mooring is stationary.
const buoy = `
  ${pond}
  <g>
    ${stroke("M113 109L128 55 143 109M122 81L137 96M133 81L118 96M111 77H145", "deep",2.5)}
    ${paint("M112 81h32v4h-32ZM107 105h42l-2 6h-38Z", "deep")}
    ${paint("M116 67h24v10h-24ZM121 64l7-9 7 9Z", "signal")}
    ${paint("M99 110h58l-9 16h-40Z", "signal")}
    ${paint("M103 117h50l-2 4h-46Z", "porcelain")}
    ${paint("M128 55V31q15 7 28 1l-4 6 5 4q-14 5-29-1Z", "signal")}
    ${stroke("M128 32V56", "deep",1.7)}
  </g>
  ${stroke("M99 128q13-4 25 0t28-1l7-1M113 136h18M133 133h11", "ridge",1.6)}
  ${stroke("M121 142h9M130 146h8", "signal", 2, .7)}
`;

const slip = `
  ${pond}
  ${paint("M108 33H150V118L129 102L108 118Z", "signal")}
  ${paint("M108 33H117V111L108 118Z", "deep",.19)}
  ${paint("M97 46L99 39Q100 33 108 33V46Z", "ridge")}
  ${stroke("M127 46v16m-8-8h16", "porcelain",2)}
  ${stroke("M99 122h18m26 0h20M119 129h19M130 134h13", "signal", 1.6,.78)}
`;

const valley = `
  ${paint("M0 25L22 37 58 44 68 51 96 50 135 62 170 88 220 95 288 120 345 98 386 97 439 61 456 67 551 23 600 10V148H0Z", "haze")}
  ${paint("M0 54L36 59 80 82 102 81 177 99 262 145 397 101 431 99 455 94 480 81 508 83 560 44 600 68V150H0Z", "far")}
  ${paint("M0 99L27 95 64 100 90 97 145 122 232 144 316 147 367 127 424 124 489 94 511 95 600 65V150H0Z", "middle",.8)}
  <rect y="110" width="600" height="40" fill="url(#lake-air)"/>
  <rect y="149" width="600" height="61" fill="url(#lake-water)"/>
  ${pines(10,103,135,34,51,"ridge",.38)}
  ${pines(462,159,153,46,56,"ridge",-.43)}
  ${paint("M0 83L69 132 99 132 168 154 195 158 0 159ZM600 100L485 144 444 153 393 156 600 164Z", "ridge")}
  ${pines(0,146,61,78,27,"deep",.4)}
  ${pines(537,162,93,73,29,"deep",-.39)}
  ${paint("M0 142L65 161 115 166 126 172 0 174ZM600 124L560 154 518 162 477 169 600 174Z", "deep")}
  ${water(0,157,600,52,168,"glint",.64)}
  ${water(1,173,580,37,101,"ridge",.52)}
  ${grain}`;

const flight = `
  ${sun(193,68,44)}
  ${paint("M54 93L73 89 107 91 123 94ZM177 37l47-4 42 4ZM13 75l27-2 15-3 33 5ZM202 102l43-3 41 4Z", "far",.64)}
  <g>
    ${stroke("M10 135C54 140 104 135 102 112S53 101 69 128Q95 165 167 102", "signal", 1.8)}
    ${paint("M85 59L257 22 168 121 153 87Z", "middle")}
    ${paint("M85 59L257 22 153 87Z", "porcelain")}
    ${paint("M153 87L257 22 168 121Z", "ridge")}
    ${paint("M168 121L175 94 208 104Z", "deep")}
    ${paint("M175 94L257 22 235 121Z", "porcelain")}
    ${paint("M175 94L235 121 237 113Z", "fold")}
    ${stroke("M96 60l56 23 87-54M184 92l50 21", "far", 1,.82)}
    ${paint("M205 108L251 34 211 111Z", "signal")}
  </g>`;

// Each swatch is also a small preview of the selected paper.
const vignettes = {
  paper: sun(69, 22, 10) + paint("M0 38L24 22 39 30 55 27 76 38 100 29V51H0Z", "far") +
    paint("M0 41L14 32 33 39 48 41 82 40 100 34V45H0Z", "middle") +
    '<g transform="translate(58 48) scale(.49)">' + sail + '</g>',
  sage: sun(38, 21, 9) + paint("M0 37L32 27 59 40 87 17 100 27V52H0Z", "far") +
    pines(0,49,24,25,9,"ridge") + pines(64,46,36,34,14,"deep",-.14) +
    paint("M0 43L45 49 0 52ZM100 37L51 48 100 52Z", "deep"),
  blue: sun(46, 17, 10) + paint("M0 34L30 21 52 35 75 14 100 32V48H0Z", "far") +
    paint("M0 47L24 36 34 37 52 24 69 39 83 35 100 26V48Z", "ridge") +
    paint("M42 32L52 24 60 31 51 29 49 31 48 30Z", "porcelain"),
  night: disc(65,18,10,"sun") + disc(61,15,9,"sky") +
    marks(19,10, rand => disc(rand(100), rand(32),.6,"glint")) +
    paint("M0 24L21 30 31 37 53 44 71 41 85 33 100 32V46H0Z", "deep"),
};

// Small prints for the running head and the space below TXT chapter titles.
const swifts = (x, y, scale) => `
  <g transform="translate(${x} ${y}) scale(${scale})">
    ${paint("M-11 -4Q-3 -5 0 0Q5 -6 13 -5Q6 -4 0 2Q-3 -2 -11 -4Z M16 5Q20 4 23 7Q26 3 31 4L23 9Z M-23 9Q-18 7 -15 11Q-12 8 -8 9L-15 13Z", "ridge")}
  </g>`;

const skyway = `
  ${disc(125, 18, 12, "setting-sun")}
  ${stroke("M35 21H103M142 21H199M62 24H90M165 24H184", "far", .85)}
  ${paint("M0 28H75L90 23L98 24L115 17L142 28H240L125 29Z", "haze")}
  ${paint("M90 28L114 22L125 25L142 20L162 28Z", "middle", .86)}
  ${paint("M117 28L140 25L147 23L172 28Z", "ridge")}
  ${stroke("M83 31H151M104 34H117M124 34H135", "middle", 1, .64)}
  ${swifts(88, 11, .56)}`;

const crossing = `
  ${paint("M0 16L103 15.3V16.7ZM260 16L157 15.3V16.7Z", "middle")}
  ${stroke("M76 19H99M161 19H184M108 16H119M141 16H152M121 19H139M126 22H134", "middle", .9, .75)}
  ${paint("M117 10L131 13L143 9L137 16H123Z", "ridge")}
  ${paint("M121 4L136 12L129 16Z", "signal")}
  ${paint("M129 16L136 12L140 3Z", "middle")}`;

// The train runs along a stone viaduct. Only the spare height beneath
// the contents list is used, including when a chapter group expands.
const viaduct = `
  <path fill="url(#lake-air)" d="M0 0H280V102H0Z"/>
  ${sun(193, 48, 20)}
  <g transform="scale(.42 .85)">${stars}</g>
  ${swifts(132, 49, .62)}
  ${paint("M0 41L43 53L61 50L100 72L140 63L154 65L202 47L234 60L280 30V108H0Z", "haze")}
  ${paint("M0 64L60 42L102 77L128 84L169 68L186 74L214 64L237 67L280 53V112H0Z", "far")}
  ${paint("M44 48L60 42L78 57L59 48L53 51L56 46Z", "porcelain", .8)}
  ${paint("M0 49L41 64L65 66L128 99L173 85L211 82L280 46V114H0Z", "middle")}
  <path fill="url(#lake-water)" d="M0 102H280V165H0Z"/>
  ${water(0,104,280,61,126,"glint",.82)}
  ${water(30,111,220,49,67,"middle",.69)}
  ${water(173,103,38,48,32,"sun",.94)}
  ${paint("M0 83H280V86H0Z", "ridge")}
  ${marks(7, 123, (_, i) => {
    const x = 19 + 39 * i;
    return paint(`M${x} 86h39v26h-5v-9a14 14 0 0 0-28 0v9h-6Z`, "ridge") +
      paint(`M${x+6} 112v-9a14 14 0 0 1 14-14q-10 4-10 14v9Z`, "deep") +
      stroke(`M${x-5} 112h15m-12 3h11m-7 3h5`, "ridge", 1.4, .68);
  })}
  ${stroke("M25 82H263", "deep", 1.5)}
  ${marks(3, 13, (_, i) => {
    const x = 91 + i * 28;
    return paint(`M${x} 81v-7h24l3 4v3Z`, "signal") +
      stroke(`M${x+1} 77h24`, "porcelain", 1.9) +
      stroke(`M${x+4} 76v2m4-2v2m4-2v2m4-2v2m4-2v2`, "signal", 1);
  })}
  ${pines(0,86,57,32,21,"ridge",.34)}
  ${pines(211,105,70,41,21,"ridge",-.38)}
  ${paint("M0 77L32 83L51 99L66 103L85 119H0ZM280 84L258 91L241 104L222 107L203 116H280Z", "ridge")}
  ${pines(0,104,31,53,15,"deep",.48)}
  ${pines(239,120,41,43,18,"deep",-.39)}
  ${paint("M0 91L24 107L46 116L72 125L0 129ZM280 96L260 110L217 123H280Z", "deep")}
  ${water(0,127,59,13,12,"ridge",.68)}
  ${water(222,124,58,13,18,"ridge",.69)}
  <rect width="280" y="40" height="125" fill="url(#lake-print)" opacity=".36"/>`;

// Distant banks, outside the paper. The two views share a waterline.
const shallows = `
  <path fill="url(#lake-water)" d="M0 259H300V400H0Z"/>
  ${water(0,260,300,140,188,"glint",.88)}
  ${water(0,268,300,131,160,"ridge",.48)}
  ${water(47,259,180,99,74,"porcelain",.78)}`;

const headwaters = `
  ${paint("M0 38L61 113L79 118L135 158L166 147L235 185L300 179V260H0Z", "far")}
  ${paint("M0 102L58 135L99 174L112 171L166 197L184 194L242 228L300 239V260H0Z", "middle")}
  ${paint("M0 154L37 170L77 200L121 212L230 259H0Z", "ridge")}
  ${shallows}
  ${pines(0,241,154,59,67,"ridge",.22)}
  ${paint("M0 213L53 239L143 263L201 278L0 282Z", "ridge")}
  ${pines(0,273,90,120,31,"deep",.34)}
  ${paint("M0 238L46 274L74 286L111 292L159 308L0 313Z", "deep")}
  ${water(0,314,150,28,41,"deep",.8)}
  <rect width="300" y="154" height="246" fill="url(#lake-print)" opacity=".4"/>`;

const boathouse = `
  ${swifts(152, 78, 1.18)}
  ${paint("M0 176L48 183L100 164L119 166L172 133L186 136L231 100L267 116L300 88V259H0Z", "far")}
  ${paint("M189 137L231 100L255 112L236 109L224 120L223 113Z", "porcelain")}
  ${paint("M0 216L57 192L84 195L155 180L186 161L230 167L300 119V259H0Z", "middle")}
  ${paint("M0 253L64 231L80 232L172 199L209 201L300 162V259H0Z", "ridge")}
  ${shallows}
  ${pines(166,264,134,79,64,"ridge",-.18)}
  ${paint("M87 270L157 254L300 203V269Z", "ridge")}
  ${pines(226,263,74,124,22,"deep",-.04)}
  ${paint("M158 268V240L172 225L188 239V268Z", "fold")}
  ${paint("M187 268V239H230V268Z", "porcelain")}
  ${paint("M152 243L172 222H217L235 243H186L172 229L159 243Z", "signal")}
  ${paint("M167 251H176V268H167Z", "deep")}
  ${paint("M194 248H202V257H194ZM211 248H219V257H211Z", "window-light")}
  ${paint("M226 259L273 239L300 232V279L138 273L129 268H219Z", "deep")}
  ${stroke("M69 270H164M74 263V284M107 264V283M140 264V282", "deep", 3)}
  ${water(74,277,85,18,20,"deep",.68)}
  ${water(169,283,56,24,20,"signal",.9)}
  ${water(225,279,74,45,45,"deep",.9)}
  <rect width="300" y="108" height="292" fill="url(#lake-print)" opacity=".44"/>`;


// A lakeside observatory with a copper slit dome and a constellation overhead.
const observatory = `
  <rect width="680" height="210" fill="url(#lake-dusk)"/>
  ${marks(102, 321, random => disc(180 + random(500), random(113), .4 + random(10) / 10, "glint", .72))}
  <g stroke-dasharray="3 4">
    ${stroke("M248 123Q411 -22 667 15M421 107Q560 12 724 38", "sun", .85, .56)}
  </g>
  ${stroke("M346 49L383 34L400 56L439 47L456 67", "glint", .9, .64)}
  ${[[346,49],[383,34],[400,56],[439,47],[456,67],[623,37],[290,71]].map(([x,y]) =>
    `<g transform="translate(${x} ${y})">${paint("M0-5L1-1L4 0L1 1L0 5L-1 1L-4 0L-1-1Z", "sun")}</g>`).join("")}
  ${disc(479,33,23,"glint",.09)}
  ${disc(479,33,17,"glint",.13)}
  ${paint("M487 21A14 14 0 1 0 492 40A13 13 0 0 1 487 21", "sun")}
  ${paint("M70 142L210 84L275 106L311 87L361 111L379 103L393 108L439 82L451 86L470 77L525 111L592 86L635 95L680 66V166H70Z","far",.8)}
  ${paint("M210 147L293 103L359 136L404 108L431 123L497 97L540 128L643 94L680 70V161H210Z","middle")}
  ${paint("M182 156L266 123L350 148L370 136L397 143L457 125L517 143L680 93V163H182Z","ridge",.75)}
  <rect y="153" width="680" height="57" fill="url(#lake-water)"/>
  ${water(170,153,510,57,185,"glint",.54)}
  ${water(331,158,349,52,91,"middle",.48)}
  ${water(448,153,59,54,48,"sun",.87)}
  ${paint("M417 168L479 146L509 134L581 128L620 113L680 94V178Z","ridge")}
  ${pines(585,138,95,42,60,"ridge",-.39)}
  <g transform="translate(546 102)">
    ${paint("M-32 0A32 32 0 0 1 32 0V36H-32Z","porcelain")}
    ${paint("M0 -32A32 32 0 0 1 32 0V36H9V0Q12 -20 0 -32Z","fold")}
    ${stroke("M0 -32Q-18 -22 -19 0M0 -32Q23 -27 23 0M-33 5H32","ridge",1.4,.68)}
    ${paint("M-4 -33Q-17 -18 -14 0H-2Q-7 -16 1 -33Z","deep")}
    <g transform="translate(-9 -14) rotate(32)">
      ${paint("M-40 -6H1V6H-40Z","deep")}
      ${paint("M-38 -4H-8V2H-38Z","porcelain")}
      ${paint("M-44 -8H-37V8H-44ZM-17 -6h4V6h-4Z","signal")}
    </g>
    ${paint("M-35 -2H35V2H-35ZM-24 12h5v10h-5ZM-11 12h5v10h-5ZM2 12h5v10H2ZM15 12h5v10h-5ZM-33 29H34V38H-33Z","deep")}
    ${paint("M-59 19H-31V35H-59ZM30 11H61V32H30Z","porcelain")}
    ${paint("M-64 20L-57 12H-31V20ZM29 14V6H60L67 14Z","signal")}
    ${paint("M-54 24h5v7h-5ZM-44 24h5v7h-5ZM38 18h6v8h-6ZM50 18h5v8h-5Z","ridge")}
  </g>
  ${paint("M432 177L465 162L488 142L506 134L569 130L606 119L637 120L680 104V210H589L613 201L569 194L545 183Z","deep")}
  ${pines(609,136,71,52,49,"deep",-.28)}
  ${pines(463,166,38,28,15,"deep",-.42)}
  ${stroke("M500 144H540L523 152H555L531 161H559L542 170H583L551 182","middle",2,.85)}
`;

const lakes = {
  observatory: [680, 210, observatory],
  skyway: [240, 40, skyway],
  crossing: [260, 24, crossing],
  viaduct: [280, 165, viaduct],
  headwaters: [300, 400, headwaters],
  boathouse: [300, 400, boathouse],
  headland: [680, 210, headland],
  inlet: [240, 176, inlet],
  valley: [600, 210, valley],
  flight: [300, 160, flight],
  buoy: [260, 164, buoy],
  slip: [260, 164, slip],
  anchorage: [260, 164, pond + '<g transform="translate(130 107) scale(1.95)">' + sail + '</g>'],
};
for (const [name, landscape] of Object.entries(vignettes)) {
  lakes[name] = [100, 62, landscape + water(0, 45, 100, 15, 21, "middle", .71)];
}

export function scene(name) {
  const [w, h] = lakes[name];
  return `<svg class="lake lake-${name}" viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false"><use href="#scene-${name}"/></svg>`;
}

export function mountLake(doc) {
  const gradient = (id, start, end, fade = false) =>
    `<linearGradient id="lake-${id}" x2="0" y2="1">
      <stop stop-color="var(--${start})" stop-opacity="${fade ? 0 : 1}"/>
      <stop offset="1" stop-color="var(--${end})"/>
    </linearGradient>`;
  doc.body.insertAdjacentHTML("afterbegin", `<svg class="lake-defs" aria-hidden="true" focusable="false">
    <defs>
      <pattern id="lake-print" width="89" height="59" patternUnits="userSpaceOnUse">
        ${stroke(marks(380,93, r => `M${r(89)} ${r(59)}h${r(4)*.4}`), "glint", .85)}
        ${stroke(marks(170,31, r => `M${r(89)} ${r(59)}h${r(3)*.52}`), "deep", .55)}
      </pattern>
      ${gradient("sky", "sky", "horizon")}
      ${gradient("air", "horizon", "horizon", true)}
      ${gradient("water", "haze", "middle")}
      ${gradient("dusk", "deep", "horizon")}
      ${gradient("shallows", "haze", "rail")}
      <linearGradient id="lake-beam"><stop stop-color="#fff6c9" stop-opacity="0"/><stop offset="1" stop-color="#ffe397"/></linearGradient>
      ${Object.entries(lakes).map(([name, [, , drawing]]) => `<g id="scene-${name}">${drawing}</g>`).join("")}
    </defs>
  </svg>`);
  // A single alpha mask lets small cards share the same fine lines in any theme.
  const currents = Array.from({length: 18}, (_, i) =>
    `M0 ${80 + i * 2}C88 ${106 + i * 3} 122 ${16 + i * 7} 178 ${44 + i * 4}S284 ${6 + i * 7} 330 ${5 + i * 6}`
  ).join("");
  const mask = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><path d="${currents}" stroke="black" fill="none" stroke-width="1.2"/></svg>`;
  doc.body.style.setProperty("--lake-current", `url("data:image/svg+xml,${encodeURIComponent(mask)}")`);
  doc.querySelector(".reader-sky").innerHTML = scene("skyway");
  doc.querySelector(".chapter-rule").innerHTML = scene("crossing");
  doc.querySelector(".toc-landscape").innerHTML = scene("viaduct");
  doc.querySelector(".reader-shores").innerHTML = scene("headwaters") + scene("boathouse");
  doc.querySelector(".rail-inlet").innerHTML = scene("inlet");
  doc.querySelector(".empty-art").innerHTML = scene("buoy");
  doc.querySelector("#drop-zone").insertAdjacentHTML("afterbegin", scene("flight") + scene("valley"));
}
