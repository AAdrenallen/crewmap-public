# Part design sheet (T2)

Each line is one part id. The 2–3 features are what the part must read as in a ~96 px sprite from a 3/4 front view.
`_B*` = fitted for a body group; `_H`/`_W` = hair with/without a hat. Style: chunky, bevelled, flat colour, no textures.
Every feature must survive in silhouette OR as a contrasting trim (a `*2_*` / `accent` material).

## body (4) — torso + limbs, the skeleton every outfit wraps
- slim — narrow flat ribcage, thin straight arms and legs, small hands; every top fits this torso (`_Bslim`).
- regular — balanced shoulders, medium limbs, the default proportions.
- broad — wide square chest with pecs, thick arms with bicep/forearm swell, bigger hands; tops follow the square chest.
- curvy — bust, pinched waist, full hips, softer arms and fuller thighs; tops follow the bust and waist.

## hair (25) — reads by silhouette around the skull
- buzz — a tight low cap hugging the skull, no volume, thin rim at the hairline.
- short — low rounded cap with a slightly higher crown and a soft fringe line.
- curly — cloud of overlapping round bumps, medium volume, uneven bumpy outline.
- bob — blunt rounded bowl to the jaw, even edge, side volume, no bangs.
- long — falls past the shoulders, two long side curtains behind the arms, rounded hem.
- bun — a round knot on top-centre, hair otherwise pulled tight to the skull.
- mohawk — shaved sides, one tall strip of hair only along the crown ridge.
- afro — a big near-spherical volume around the whole head, far wider than the face.
- ponytail — hair swept back tight, one long tapering tail hanging down the back.
- fade — very short tapered sides into a low crown, clean gradient hairline, no fringe.
- wavy — medium length with a regular S-curve wave along the side hem.
- pigtails — two side tails tied low at ear height, hair off the top of the head.
- braids — a row of distinct parallel strands falling down the back/sides.
- slicked — hair combed straight back off the face, a smooth flat crown, no fringe.
- quiff — hair swept up and forward, a tall rounded puff at the front hairline.
- mullet — short crown, longer tail at the back and nape, shaved/short sides.
- spiky — several sharp triangular spikes sticking out all round the head.
- sidePart — hair split on one side, volume and a part-line on one temple only.
- pixie — very short, asymmetric, a flick up at one side and a short fringe.
- dreads — many thick round tubes hanging below the shoulders, bumpy round strands.
- bowl — a straight blunt fringe across the forehead plus a rounded bowl to the jaw.
- spaceBuns — two round buns high on either side of the top of the head.
- undercut — very short shaved under-layer with a longer top swept to one side.
- topKnot — all hair gathered into a single knot high at the back of the crown.
- cornrows — tight parallel ridge lines radiating from the front hairline to the back.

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
- shorts — leg ends mid-thigh, a waistband, no hem below the knee.
- skirt — A-line flare from the waist, a single hem, no leg split.
- joggers — tapered leg, elastic cuffed ankle, a drawstring at the waist.
- cargo — relaxed leg, boxy thigh side-pockets with flaps on each side.
- bootcut — straight to the knee, then a subtle flare out at the ankle.
- skinny — very narrow tapered leg, snug through thigh and ankle.
- baggy — very loose wide leg with heavy folds, a dropped low hem.
- leggings — tight to the ankle, no waistband detail, smooth thin leg.
- overalls — bib across the chest with two straps over the shoulders, pockets on the bib.
- pleated — pleated A-line skirt with a neat pleat line, knee length.
- kilt — knee-length, deep horizontal pleats, a flat front apron panel.
- capri — leg ends just below the knee, otherwise slim.
- flares — straight to the knee then a wide trumpet flare at the hem.
- harem — loose baggy leg gathered and cuffed at the ankle, low draped crotch.
- chinos — straight leg, a clean waistband and belt loops, casual hem.
- bikeshorts — very short, tight, ends high on the thigh, no pocket detail.
- boardshorts — short and loose, a drawstring waist, leg ends mid-thigh.
- cutoffs — short, frayed/distressed hem edge, straight leg.
- palazzo — very wide flowing leg from the waist to the ankle.

## shoes (7)
- sneakers — low ankle, a lace panel, a flat thick sole with a toe bumper.
- boots — ankle-high shaft, a heel block, a thick lugged sole.
- sandals — open toe, a couple of straps, the foot (skin) visible.
- hightops — a high ankle collar, lace panel, a white sole stripe.
- loafers — closed low shoe, a contrasting strap/medallion across the instep, thin sole.
- clogs — a thick block sole with a hollow gap under the foot, a closed rubber top.
- slippers — a soft rounded top, an open back, a fuzzy rounded outline.

## hat (19)
- cap — a low rounded crown with a stiff forward brim/peak.
- beanie — a snug ribbed cap to the top of the head, a folded band, no pom.
- bucket — a soft round crown and a short turned-down brim all round.
- tuque — a ribbed cap, a wide folded cuff, a pom-pom on top.
- crown — a flat band with five pointed spikes, gold with a small gem.
- backCap — a cap worn backwards: brim at the back, a button and eyelets at the front.
- cowboy — a wide curled brim, a pinched crown, a band around the base.
- topHat — a tall flat-topped cylinder with a wide flat brim and a band.
- party — a tall cone, a curled tip, a couple of small pompoms, a band.
- chef — a tall puff-top toque, a pleated band, tall and cylindrical.
- viking — a dome helm with a nose guard and two side horns.
- pirate — a wide brim, a tall triangular cocked crown, a skull/band detail.
- hardHat — a dome with a small front brim and a centre ridge rib.
- propeller — a small round cap with a three-blade propeller spinning on top.
- catEars — a band with two large rounded triangular ears on the top sides.
- sombrero — a very wide brim, a tall pinched crown, a small centre bump.
- wizard — a tall floppy cone with a brim, a star tip, slight droop.
- beret — a soft flat disc tilted to one side, a small stalk on top.
- headband — a wide band across the forehead, a small knot/tail at the side.

## glasses (18)
- round — round lenses, a thin bridge, a gentle keyhole top.
- square — rectangular lenses, a straight top bar, small squared corners.
- shades — dark teardrop/way lenses, thick top bar, curved.
- visor — a single horizontal strip across the eyes, no full frame.
- boxed — chunky square frames, thick rims, bold and wide.
- wire — thin metal rims, small round lenses, a fine double bridge.
- aviator — teardrop lenses, a double bridge, a slim metal frame.
- slim — a narrow low-profile strip, thin, close to the face.
- cyber — a single wide translucent band with a notch, angular.
- heart — heart-shaped lenses, a small centre dip at the bridge.
- star — star-shaped lenses, five points, playful.
- paper3d — a folded papery 3D glasses frame, a thick centre nose block, red/cyan lenses.
- monocle — a single round lens on one eye with a small ring below.
- nerd — rectangular lenses with a taped corner and a small screw, scholarly.
- goggles — two round lenses in a band, a rubber strap, a valve on each.
- pixel — a blocky pixel-art frame, square segmented rims.
- steampunk — round brass-rimmed lenses, a side crank, a small gear.
- catEye — lenses flicking up at the outer corners, an upturned almond shape.

## accessory (25)
- backpack — straps over the shoulders, a body visible behind the torso, a top loop.
- scarf — a loop around the neck with two ends hanging down the chest.
- headphones — two round ear cups over the ears, a band over the top of the head.
- chain — a thick loop of beads/links resting around the neck, a small pendant.
- cape — a panel draping from the shoulders down the back, a clasp at the neck.
- earrings — a small ring/drop at each ear lobe.
- bandana — a cloth knotted at the back of the head with a tail, a band at the forehead.
- mask — a cloth covering the mouth and nose, ear loops, a nose line.
- facePaint — a couple of stripes/chevrons across the cheeks and under the eyes.
- freckles — small dots scattered across both cheeks and the bridge of the nose.
- beard — a full chin and jaw beard with a moustache, covering the lower face.
- goatee — a beard only on the chin and around the mouth, cheeks clean.
- moustache — a straight bar above the upper lip, no beard.
- handlebar — a moustache curled up at both ends, thick and upturned.
- scar — a short line (a few notches) across one brow or cheek.
- bowTie — a small bow at the collar, two wings and a centre knot.
- tie — a long tie hanging from the collar down the chest, a knot at the neck.
- pearls — a strand of small round beads resting around the neck.
- wings — a pair of feathered wings folded out from the back/shoulders.
- halo — a thin ring floating just above the head.
- antennae — two thin stems with a bulb at the end, rising from the top of the head.
- tail — a long tapering tail curving out and up from behind the waist.
- eyePatch — a patch over one eye with a band across the face.
- blush — two round soft marks on the cheeks.
- horns — two small curved horns rising from the top sides of the head.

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
