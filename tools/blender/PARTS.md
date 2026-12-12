# Part design sheet (T2)

Each line is one part id. The 2–3 features are what the part must read as in a ~96 px sprite from a 3/4 front view.
`_B*` = fitted for a body group; `_H`/`_W` = hair with/without a hat. Style: chunky, bevelled, flat colour, no textures.
Every feature must survive in silhouette OR as a contrasting trim (a `*2_*` / `accent` material).

## body (4) — torso + limbs, the skeleton every outfit wraps
- slim — narrow shoulders and flat ribcage, thin straight arms and legs, small hands; every top fits this torso (`_Bslim`).
- regular — balanced shoulders, medium limbs, the default proportions.
- broad — extra-wide shoulders, a square chest with pecs, thick arms with bicep/forearm swell, bigger hands; tops follow the square chest.
- curvy — bust, pinched waist, wide full hips, softer arms and fuller thighs; tops (and every outfit, fitted per body) follow the bust, waist and hips.

## hair (25) — one sculpted mass per style (smooth hairline, clump grooves, rolled hem) + lofted extras; baked COLOR_0 shade
- buzz — tight round cap, crisp squared lineup at the temples, no grooves.
- short — neat crew: rounded crown, short fringe of small points brushed to one side.
- curly — medium cloud: lumpy curl surface all round, round lobes at the hem.
- bob — blunt chin-length bowl, side part, straight hem turned under, no bangs.
- long — past the shoulders, centre part, face-framing front, soft V points at the hem.
- bun — sleek pulled-back mass with comb lines up to a big round spiral knot on top.
- mohawk — dark shaved round sides, one tall crest of blades from forehead to nape.
- afro — big round halo far wider than the face, lumpy surface; puffs below a hat brim.
- ponytail — swept back tight with comb lines, one long tail swinging from the back of the crown.
- fade — skin fade: sides taper from dark to skin at the ears and nape, short textured crop on top.
- wavy — shoulder length, S-wave down the lengths, side part, piecey hem.
- pigtails — centre part, two tails tied low at ear height swinging out and down.
- braids — centre part, two thick twisted plaits in front of the shoulders, banded ends with a tuft.
- slicked — combed straight back: high smooth front lift, broad comb ribbons over the top, no fringe.
- quiff — tight sides, one tall rounded puff rising off the front hairline.
- mullet — short fringed top, tight sides, long flicky tail at the nape.
- spiky — short base + a ring of chunky pointed spikes all round the head.
- sidePart — deep part on one temple, volume swept over to the other side.
- pixie — cropped and piecey, long pointed fringe sweeping across one brow, short nape.
- dreads — many thick knobbly locs to the shoulders round the back and sides, two in front.
- bowl — mushroom dome, one level blunt hem from brow to nape, thick rolled edge.
- spaceBuns — centre part, two round spiral buns high on either side of the crown.
- undercut — dark shaved under-layer + a long top flopped over to one side.
- topKnot — sleek mass, small knot high at the back of the crown with a splayed tuft.
- cornrows — snug dark base with raised beaded braid rows running front to back.
- lob — long bob: blunt straight hem at the shoulders, side part (older builds: bob).
- curtainBangs — long hair with a centre-parted fringe sweeping out to the cheekbones (older builds: long).
- shag — layered shag: full choppy crown, feathered fringe, piecey layers at jaw and neck (older builds: wavy).
- messyBun — uneven lumpy mass, a lopsided two-knot bun with loops sticking out, long face-framing strands (older builds: bun).
- frenchCrop — skin-short dark sides, choppy textured top, thick blunt fringe straight across the brow (older builds: short).
- receding — short and neat with an M-shaped receding hairline (older builds: short).

## face (6) — expression on the shared head; read by mouth + brows
- smile — open eyes, closed smile with curled corners, rosy blush.
- grin — happy ^^ arc eyes, big open D mouth with teeth and tongue, high brows, big blush.
- cool — heavy half lids with a straight lid line (no lashes), one brow raised, the other low, lopsided smirk.
- wink — one open eye, one ^ arc, cheeky open smile with the tongue poking out, blush.
- calm — closed downward-resting lids, level soft brows, small gentle smile.
- surprised — wide eyes with small irises/pupils, high arched brows, round O mouth with a dark rim.

## top (6)
Fitted per body (`_B<body>`); fabric = greyscale knit tile on `top` (UV scale per piece; stretched = rib) × baked vertex shading.
- tee — short rolled sleeves, ribbed crew band, rolled hem, star print on the chest (trim colour).
- hoodie — thick hood roll around the neck with the hood body on the back, kangaroo pocket, drawstrings + aglets, ribbed cuffs and hem band, baggy fleece.
- jacket — open front over a trim-colour inner tee, lapels + rolled collar, flap chest pockets with buttons, longer straight hem, long sleeves with cuffs.
- tank — sleeveless, deep armholes, scoop neck, rib knit, contrast binding and hem.
- sweater — vertical rib knit body with three braided cables, thick roll neck, puffy knit sleeves, chunky ribbed cuffs and hem band.
- jersey — contrast V-neck, big "10" on the chest, contrast side panels, short wide sleeves with contrast cuffs and stripes, contrast hem.

## bottom (20)
- jeans — straight leg, waistband with belt loops, front fly seam, indigo default.
- shorts — tailored twill shorts just above the knee, deep flat turn-up, slightly open hem.
- skirt — short skater skirt: wide circle flare from the waist into soft round flutes, thick hem lip, no leg split.
- joggers — soft knit, tapering hard into a tall ribbed elastic cuff with the leg blousing over it, drawcord with aglets; no side stripe.
- cargo — ripstop grid fabric, relaxed straight leg, big bellows pockets angled forward with flap and two snaps, knee seam, drawcord ankle.
- bootcut — 70s denim, fitted to the knee, then one straight cone kicking wide over the shoe to the floor; plain outseam.
- skinny — denim, narrowest leg, cropped above the ankle with a tiny roll, ripped knees (white threads).
- baggy — wide straight leg (set apart so the split shows) with heavy stacked rolls puddling on the shoe.
- leggings — second-skin knit with a front sheen highlight, calf/knee shaped, raised flatlock seam spiralling down the inner front, no hem.
- overalls — denim bib with straps, gold buckles, bib pocket, side buttons; straight leg with a deep double roll-up.
- pleated — knee length, smooth hip yoke then crisp knife pleats all round, contrast hem stripe.
- kilt — tartan (plaid in any colour), knee length, flat front apron with a fringed edge and gold pin, box pleats at sides/back, leather hip straps.
- capri — slim twill leg ending mid-calf, side slit at the hem with a button.
- flares — tight to the knee, then a wide trumpet bell over the shoe with a soft wavy hem.
- harem — ballooning leg gathered into a long ruched ankle band, dropped crotch drape, sash waist.
- chinos — twill, slim taper, ankle length, pressed front/back crease, neat flat turn-up, slant pocket welts.
- bikeshorts — very short, tight knit with sheen, wide contrast side panel, thin gripper hem.
- boardshorts — long and loose to the knee, V notch at the outer hem, bold curved contrast side panel, drawcord with aglets.
- cutoffs — denim, short, white frayed fringe at the raw hem, pocket bags peeking out below it.
- palazzo — very wide high-waisted leg flaring to a floor-sweeping fluted hem.

## shoes (7)
- sneakers — low chunky runner: thick flared light midsole with a dark outsole line and toe spring, laces, side swoosh, padded collar.
- boots — ankle-high shaft with a padded collar, deep lugged dark sole, tall rounded toe, speed hooks, back pull loop.
- sandals — open: footbed, bare foot with four toes, two straps hugging the forefoot, ankle strap with a buckle.
- hightops — tall laced shaft to mid-calf, big rubber toe cap, flat sole with a dark stripe, round ankle patch.
- loafers — long slim pointed-round toe, thin sole + stacked heel, moc-toe seam, penny strap across the instep.
- clogs — tall platform sole with toe rocker and an arch gap, bulbous round toe, vent holes, heel strap with rivets.
- slippers — bunny: plush fuzzy dome, thin soft sole, tall pink-lined ears, eyes + nose, fluffy collar.

## hat (19)
All hats carry baked soft shading (COLOR_0, 0.4–1.0, darker toward the head and under brims) times the user colour; knits get rib columns.
- cap — a low rounded crown with a stiff forward brim/peak.
- beanie — a snug short knit cap with real ribs (baked light/dark columns), a tall folded cuff, a small leather patch at the front, no pom.
- bucket — a soft round crown, a floppy turned-down brim all round with a stitch line, a band.
- tuque — a drooping ribbed stocking cap, a plush rolled cuff, a big pom-pom on the tip.
- crown — one flared gold band rising into five sharp points with orbs on the tips, gems between, velvet cushion.
- backCap — a cap worn backwards: brim at the back, a button and eyelets at the front.
- cowboy — a wide curled brim, a pinched crown, a band around the base.
- topHat — a tall flat-topped cylinder with a wide flat brim and a band.
- party — a tilted cone with baked spiral stripes, a ruffled frill rim, a pompom tip, a chin elastic.
- chef — a tall toque: plain band, sharp vertical pleats, a puffed mushroom top overhanging them.
- viking — a steel dome with a riveted gold brow band, a round front-to-back ridge, two big curved horns.
- pirate — a captain's bicorne worn side to side (tall crescent, pointed tips), gold edge piping, skull-and-bones badge.
- hardHat — a smooth shell with a thick moulded centre ridge, an all-round brim with a long front peak, a front badge.
- propeller — a four-panel two-tone cap, a short contrast bill, a brass stalk and a big two-blade propeller.
- catEars — a round padded band with two big smooth rounded-triangle ears, pink inners.
- sombrero — a very wide brim, a tall pinched crown, a small centre bump.
- wizard — a tall floppy cone with a brim, a star tip, slight droop.
- beret — a soft flat disc tilted to one side, a small stalk on top.
- headband — a puffy ribbed sweatband across the forehead, a knot at the right side with two fluttering tails.

## glasses (18)
All rims except round/wire/aviator/pixel/paper3d are moulded acetate (rounded squircle section, smooth); `frame` and `lens_*` carry baked COLOR_0 shading (frames lit front/top, lenses darker at the top).
- round — Lennon: small perfect circles in hairline metal, low thin bridge, clear lenses.
- square — crisp horizontal rectangles in a thin even rim, clear lenses.
- shades — wayfarer trapezoid wider at the top, very thick brow, dark lenses with a white glint, metal corner pins.
- visor — a single tall ski-style wrap shield, rounded brow rim, nose pad, a long glint.
- boxed — oversized very thick chunky acetate square rims, small dark ROUND inset lenses (joke mismatch), glints.
- wire — half-rim browline: a bold metal bar over the top of each lens only, rimless lower edge, nose pads.
- aviator — slim metal teardrops sagging to the outer bottom, double bridge, tinted lenses.
- slim — Y2K tiny narrow ovals, thin rim, dark lenses with a small glint.
- cyber — single-eye scouter: an angular tinted HUD pane over the left eye on a boom arm from a chunky ear unit with a small neon LED.
- heart — heart-shaped rims and pink lenses, a small centre dip at the bridge.
- star — five-point star rims and amber lenses, playful.
- paper3d — a folded papery 3D glasses frame, a thick centre nose block, red/cyan lenses.
- monocle — a single round gold-rimmed lens on one eye with a chain hanging down.
- nerd — tall extra-thick rounded rectangles, bridge wrapped in a block of white tape, hinge rivets.
- goggles — two round lenses in padded cups, a valve on each, a rubber head strap.
- pixel — a blocky pixel-art frame, stepped rows, white pixel glints.
- steampunk — brass tube lenses with riveted bezels, amber glass, strap and buckles.
- catEye — almond lenses with bold upswept outer wings and a rivet at each wing.

## accessory (25) — body pieces fitted per body group, ≈2 mm proud of the thickest top; baked greyscale shade (COLOR_0)
- backpack — a puffy pack wider than the torso, peeking over the shoulders; lighter top flap + zipped front pocket + grab loop; dark padded straps.
- scarf — two stacked ribbed knit rolls round the neck; two hanging ends of unequal length with dark bands and a fringe.
- headphones — a padded arched band with a dark crown cushion; metal sliders; big round cups with plush dark pads.
- chain — chunky gold links alternating flat/upright, dipping to a domed medallion with a raised rim.
- cape — a tall flared collar fanning out behind the head (points show beside it from the front, clear of a hood); a full drape with deep folds flaring to the calves + waved hem; big gold clasps on the chest tied to its corners.
- earrings — big gold hoops hanging from a gem stud at each lobe; a gem drop inside each hoop.
- bandana — a cowboy neckerchief: a big draped triangle with a darker border, a band round the neck, a front knot with two tails.
- mask — a taut pleated panel from the nose bridge to under the chin (three pleats, darker hem); ear loops round the ears.
- facePaint — a tapered double war-paint stripe under each eye + a stripe down the nose bridge.
- freckles — a loose cluster of darker dots on each cheek + three across the nose bridge.
- beard — one volume from sideburn to sideburn with a clean cheek line, rounded and thickest under the chin; a bushy two-lobed moustache.
- goatee — a pointed chin tuft joined round the mouth by a thin moustache dropping at the corners (circle beard); cheeks clean.
- moustache — a thick chevron of two bushy lobes parted at the centre, drooping past the mouth corners; no beard.
- handlebar — thick at the centre, thin arms sweeping past the cheeks and curling up into loops.
- scar — a raised slash straight down through one brow and eye to the cheek, crossed by four dark stitches.
- bowTie — two big puffy pinched loops round a wrapped knot; folds darker towards the knot.
- tie — a tapered Windsor knot + a long blade widening down the chest to a pointed tip; diagonal stripes.
- pearls — a graduated strand of nineteen pearls (biggest at the front) + a centre drop pearl.
- wings — feathered wings swept out behind the shoulders and cupped back: an arched leading edge, six round-tipped primaries, a lighter covert row; raised so the tips show past the shoulders from the front.
- halo — a thick tilted ring floating above the head with a thin golden inner band.
- antennae — two tapering stalks arching out and forward from the crown; big glossy bobbles.
- tail — a thick devil tail curving from the small of the back out past the hip and hand; the spade tip shows from the front.
- eyePatch — a domed shield over one eye, covering its lashes and catch-lights; two dark straps round the head meeting at the back.
- blush — a soft oval on each cheek with three darker hatch strokes.
- horns — thick ridged bases at the brow corners sweeping out, up and back to sharp tips.

## rides (15) — vehicles the avatar rides; read from a 3/4 front view at map scale
- compact — a short rounded hatchback body; rounded headlights + a 2-slat front grille; a small rear lip spoiler.
- hatchback — a sporty hot-hatch; a hood vent + swept headlights over a 3-slat grille; a contrasting rear wing + diffuser fins.
- suv — a tall rugged 4×4; a bull bar + tall 4-slat grille + side steps; a roof rack with crossbars and a light bar; a spare wheel on the tail.
- sports — a low-slung mid-engine coupe; sculpted front fender arches + side intakes; a wide GT wing on struts + rear louvers + quad exhausts.
- van — a tall retro camper van; a flat cab-over nose; a roof camper pod; a sliding-door track/seam and a rear barn-door seam.
- pickup — a crew-cab 4×4 with a real open cargo bed; a ribbed bed liner + tailgate; a chrome roll bar + twin spotlights over the cab.
- convertible — a classic roadster with an open recessed cockpit; bucket seats + headrests; a raked chrome windscreen + chrome roll hoops + a steering wheel.
- motorcycle — a café/sport bike; a sculpted fuel tank + flyscreen; twin forks + a finned engine + a megaphone exhaust + spoked wheels.
- hotdog — a wienermobile: a split toasted bun around a long sausage; sear marks + a mustard zigzag + a ketchup line; a kart chassis with fenders + nudge bars.
- skateboard — a concave popsicle deck with upswept kicktails; a dark grip-tape top + a centre graphic; trucks (hangers, kingpins, bolts) + conical urethane wheels.
- scooter — a flat sculpted deck + a raked gusset neck; a twin front fork + a double clamp; core-spoked wheels + an LED headlight + bar grips.
- rocket — a retro-atomic fuselage; a stepped nose + a chrome spire tip; four delta fins + a thruster bell with a flame + a cockpit saddle/grab handle.
- cart — a tapered wire-grid shopping cart (narrower at the front); a folding child seat + rear flap; corner bumpers + a push handle + four swivel casters.
- bathtub — a roll-top Victorian clawfoot tub; gold clawfoot lion-paw feet; a gooseneck tap with twin knobs; a bubble top + a yellow ducky.
- carpet — a billowing Persian magic carpet; curled front corners; a braided gold trim with tassels + an inner medallion frame.
