# PinWar art bible

The look of PinWar's people, toys and sets, and how to make them with Nano Banana (Gemini image generation).

- **The cast** (bios, motivations, looks, all prompts): [CAST.md](CAST.md), or the clickable [artbook.html](artbook.html) with Copy buttons.
- **Source of truth:** [cast.json](cast.json). Edit it, then run `node tools/artbook/build.mjs`, which regenerates the prompts, CAST.md, artbook.html, `assets/cast/manifest.json` and the Sets section at the end of this file.

---

## 1. The world in one paragraph

**The Paragon Gala.** Shanghai, an alternate 1928.
- **The enemy.** The **Iron Lotus Syndicate**, a machine cult that believes flesh is obsolete, besieges the Bund with iron war machines.
- **The contest.** Inside the Art Deco Hotel Celestine the city holds a gala. Champions drawn from every class and corner of the treaty port compete to be crowned *Paragon*: the person who best proves that human beings are still the finest engine of progress and the most compelling thing in the room.
- **How it maps to play:**
  - Each volley is a champion's squadron in the air.
  - Each muse revealed on the backglass is another voice making humanity's case.
  - Each enemy wave is a Syndicate lieutenant's counter-argument, made in iron.

Everyone in the book, villains included, has a one-line **case** for what progress is. The tension between those cases is the story.

| Group | Count | In the game | Generate |
|---|---|---|---|
| Champions | 8 | Squadron captains; replace `HEROINES`; rotate in the backglass captain frame | **Batch 1: first** |
| Muses | 16 | Gala patrons and judges; replace `PRINCESSES`; revealed as score thresholds are crossed | Batch 2 |
| Iron Lotus Syndicate | 6 | Phase 7 enemy power; each commands one zodiac war-machine unit | Batch 3 |
| Sets | 8 | Phase 6 toys, backglass painting, playfield mural | Any time |

The cast spans every stratum of the city:

| Stratum | Who |
|---|---|
| Fallen imperial court | Minghui |
| Tycoons | Leah, Siew-hoon, Tiexin |
| Professionals | Feng, Miriam, Shirin, Akane, Varley, Vance |
| Artists | Clarence, Teddy, Yuqiao, Sarangerel |
| Working people | Dahai (dockworker), Ah-San (rickshaw), Cuiying (silk mill), Hoi-yan (fisher), Lucien (tram), Shuying (street food), Aynur (smith), Dolkar (caravan) |
| Underworld | Isabel, Hoi-yan, Bianzhen |
| Émigrés and refugees | Vera, Miriam, Seo-yeon |
| Clergy | Qingxu |
| Police | Harjeet |
| Students and revolutionaries | Seo-yeon, Cuiying |

## 2. Pillars

Your brief: **“sexy multi-ethnic, Shanghai-noir, photorealistic, elaborate costumes (red carpet meets imperial harem meets smokey seaport dive bar).”**

1. **Noir light.** Every image is lit like a 1930s studio still that has wandered into a dockside bar: one hard key, slatted shadows, smoke, black that stays black.
2. **Photoreal people.** Real skin with pores, sweat and scars, real fabric weight, real jewellery. No airbrushed doll faces and no illustration look, except in the backglass painting.
3. **A city of everyone.** Treaty-port Shanghai held people from the whole of China and half the world, and every one of them is the protagonist of their own picture.
4. **Glamour with a job.** Everyone is dressed for the gala of their life, and everyone carries the tool of their trade.

### Wardrobe thesis: three layers plus one tool

Every costume is built from the same three layers:

| Layer | What it contributes | Vocabulary |
|---|---|---|
| **Red carpet** | The silhouette | Bias-cut column gowns, thigh or hip slits, bare shoulders and backs, trains, capes, tailored tuxedos, opera gloves |
| **Imperial inner court** | The ornament | Gold-thread embroidery (phoenix, peony, crane, dragon, wave-and-mountain hems), court headdresses, jade, pearls, kingfisher-blue enamel, cloisonné, lacquer, brocade, court colours |
| **Seaport dive bar** | The grit | Sweat-sheen, smoke, rolled sleeves, tattoos, scars, worn leather, oil on the gloves, rope burns, salt spray, a cigarette-burned fur that is still worn with pride |
| **One tool** | Who they are, at a glance | Cargo hook, scalpel bag, spyglass, ticket punch, press camera, abacus, drumsticks, noodle dough |

Each garment comes from the character's own tradition and is described accurately: qipao, áo dài, jeogori with goreum, kimono and obi, deel, chuba, kebaya and sarong, Parsi gara sari, barong, changshan, samfu, Manchu court robe and headdress, Peking-opera armour, atlas ikat with doppa. Each is then re-cut the way a couturier would for a red carpet.

## 3. References

These are named for you to look at. **Prompts never name artists, films or real people**: they describe the look in plain words.

- **Yuefenpai (calendar posters), 1910s–30s Shanghai.** Hang Zhiying's studio and contemporaries: luminous skin, pastel-saturated colour, a modern woman with a qipao and a cigarette, product glamour. *Take* the confident direct gaze and the glow of the skin.
- **Bund Art Deco.** The pyramid-roofed Sassoon House, the Customs House clock, Broadway Mansions, cinema lobbies. *Take* sunbursts, stepped setbacks, chevrons, black-and-gold marble, chrome and frosted glass.
- **1930s Hollywood glamour stills and noir.** George Hurrell's portrait lighting; Josef von Sternberg and Lee Garmes on *Shanghai Express* (1932), with its butterfly key, veils, feathers and smoke. *Take* the single hard key, the sculpted cheekbones and the black backgrounds.
- **1930s Shanghai cinema** (*The Goddess*, 1934; *Street Angel*, 1937). *Take* working-class streets, lilong alleys, the dignity of the poor and rain.
- **Late-1990s Hong Kong art-house look.** Saturated red and green, cramped corridors, step-printed motion, cigarette smoke under a bare bulb, qipao after qipao. We describe this; we never name it.
- **Peking-opera mask colour code** (§8), used for the Syndicate's units and accents.
- **Craft surfaces:** carved cinnabar lacquer, cloisonné enamel, gold leaf, jade from translucent to mutton-fat, brocade.
- **Ink-wash painting** for smoke and water, and for the playfield mural.

## 4. The rig: fixed for every portrait and full figure

One lighting setup is shared by every shot, so 30 characters made in hundreds of separate generations still composite onto one backglass and match the game's renderer. It also matches the game's own lighting: a warm key with a venetian-blind gobo (Phase 3), teal rim, red lantern fill and firework haze.

| Element | Spec | Prompt words (already in every prompt) |
|---|---|---|
| Key | Hard, warm tungsten (~3200 K, #ffb46b), high camera-left | “hard warm tungsten key from high left” |
| Gobo | Venetian-blind slats across subject and wall, about −24° | “through venetian blinds, casting slatted shadow bars” |
| Rim | Cool teal neon (#2ec4c9) from behind | “cool teal neon rim light from behind” |
| Fill | Low red paper lantern (#e0372e), weak | “low red paper-lantern fill” |
| Haze | Smoke catching the beams | “drifting smoke haze glowing in the beams” |
| Blacks | Crushed, inky (#0a0607) | “inky blacks” |
| Lens | Portrait 85 mm f/1.8; full figure 50 mm f/2.8 | “85mm f/1.8…”, “50mm f/2.8, sharp head to toe” |
| Film and grade | 35 mm grain, crimson-and-jade grade, soft halation | “35mm film grain, crimson-and-jade grade, soft halation” |

**Turnaround rig** (for 3D only):
- seamless mid-grey (#808080) background, with flat even light from all sides and no cast shadows;
- relaxed A-pose, neutral expression;
- front, left profile and back views at identical scale.

This is deliberately the opposite of the noir rig: image-to-3D tools need to see the costume itself, not the mood.

### Palette

| Swatch | Hex | Role |
|---|---|---|
| Lacquer red | #7a0d1c | Dominant field, lacquer, walls |
| Oxblood black | #120406 | Shadows, backgrounds |
| Imperial gold | #d4a24c | Embroidery, trim, Deco lines (sparingly) |
| Jade | #29b8a5 | Sharp accent, jewellery, the grade's cool half |
| Teal neon | #2ec4c9 | Rim light only |
| Lantern red | #e0372e | Fill light, lanterns |
| Ivory | #f3e6cf | Silk, pearls, skin highlights |
| Kingfisher | #1d7ea8 | Court ornament accents |

Costume accents may echo the game's block-material ladder (jade #0d9488, lapis #2563eb, amethyst #9333ea, cinnabar #db2777, bronze #b45309), so people and blocks feel like one world. Each character also has a four-colour palette in cast.json, used for their placeholder plate and UI tint.

## 5. Hair and makeup vocabulary

- **Women's hair:**
  - waves: finger waves, marcel waves;
  - bobs: shingle bob, blunt bob with bangs, Eton crop;
  - updos: low chignon, twisted bun with loose strands, high sanggul, topknot under a crown;
  - braids: many fine braids with turquoise and coral, one thick braid with red cord;
  - headwear and pins: Manchu winged headdress, turban-wrapped headscarf, jewelled comb, mantilla on a tortoiseshell comb, gear hairpin, cocoon pins.
- **Men's hair:** pomaded side part, pompadour, slicked back, shaved head with stubble, long hair tied back; turban (Sikh, worn correctly with the beard groomed and the turban never removed).
- **Women's makeup:** cupid's-bow lips in dark red, plum, berry, coral or crimson; pencil-thin or strong natural brows; kohl, smoky liner, gold lid; rouge high on the cheekbones; opera blush swept to the temples; beauty marks.
- **Men's grooming:** pencil moustache, clipped beard, five-o'clock shadow.
- **Skin, always:** real texture, freckles and scars kept; sweat-sheen for the dive-bar layer. Never smoothed to plastic.

## 6. Nano Banana workflow

1. **Work through the batches in order:** the 8 champions, then the muses, then the Syndicate, then the sets. Champions appear on the backglass first.
2. **Portrait first** (3:4).
   - Paste the portrait prompt.
   - Set the aspect ratio in the app's control (AI Studio and the API have one). In the Gemini app, the “vertical 3:4” words in the prompt do the job.
   - Use the highest resolution offered (2K or 4K on the Pro model).
   - Regenerate until the face is *the* face: identity is locked here.
3. **Full figure** (2:3).
   - Start a new turn and **attach portrait.png as a reference image**, then paste the full-figure prompt.
   - If identity drifts, add at the front: *“The same woman as in the reference image.”*
4. **Turnaround** (16:9).
   - Attach the portrait, plus the full figure if the model accepts several references, then paste the turnaround prompt.
   - If the model returns only one view, add: *“three separate full-body figures side by side.”*
5. **Fix by conversation, not by rewriting.** Short edit turns keep everything else stable:
   - “Keep the face, costume and lighting exactly the same; only change the pose to …”
   - “Remove all text, signage and lettering.”
   - “Stronger venetian-blind shadow bars across the face; deeper blacks.”
   - “More smoke behind her, lit red by the lantern.”
   - “Show the whole figure head to toe with space around the feet.”
   - “Plain mid-grey background, no shadows” (for the turnaround).

   After 3–4 edits, quality tends to drift. Start a fresh chat with the best image attached as a reference.
6. **No text, ever.** Names, titles and numbers are drawn by the game. Regenerate any image with lettering or signage, and crop or regenerate around any visible watermark.
7. **No transparency.** The model returns opaque images.
   - Portraits are used *in-scene* inside backglass frames, so no matte is needed.
   - Full figures and turnarounds are matted in our pipeline (we'll add a background-removal step), so keep their backgrounds plain where asked.
8. **Save** as PNG at the exact path on each card, then tick it in the art book. Keep rejects out of `assets/`.

## 7. Output specs and file naming

| Shot | Aspect | Deliver at least | Path | Used for |
|---|---|---|---|---|
| Portrait | 3:4 | 1536 × 2048 | `assets/cast/<id>/portrait.png` | Backglass frames, unlock cards, HUD cast |
| Full figure | 2:3 | 1365 × 2048 | `assets/cast/<id>/full.png` | Gala screens, standees, matted figure cards |
| Turnaround | 16:9 | 2560 × 1440 | `assets/cast/<id>/turnaround.png` | Image-to-3D, for sculpted playfield figures |
| Toy reference | 4:3, 3:4 or 1:1 | 2048 on the long side | `assets/sets/<id>.png` | 3D toy modelling |
| Backglass | 16:9, cropped to 2.06:1 | 2560 wide | `assets/sets/backglass-bund.png` | Backglass background |
| Playfield mural | 3:4 | 1536 × 2048 | `assets/sets/playfield-huangpu-mural.png` | Playfield base texture |

`<id>` is the kebab-case id in cast.json (for example `feng-yuxian`). `assets/cast/manifest.json` lists every expected file. The game swaps out a placeholder silhouette as soon as its file appears.

## 8. Peking-opera mask colours

These are used for the Syndicate's units, for enemy telegraph colours and for accents.

| Colour | Meaning | Used by |
|---|---|---|
| Red | Loyalty, courage | Heroes' accents; Harjeet's turban |
| Black | Integrity, fierceness | Wen Tiehua → Iron Ox |
| White | Cunning, treachery | Edmund Varley → Iron Rat |
| Blue | Boldness, stubbornness | Dolores Vance → Iron Rooster |
| Yellow | Ambition, ruthlessness | Lim Siew-hoon → Iron Snake |
| Purple | Solemnity, justice | Reserved |
| Green | Chivalrous outlaws | Reserved (an underworld ally mode) |
| Gold and silver | Gods and demons | Yuan Tiexin → Iron Tiger (boss) |
| Every colour in turn | | Luo Bianzhen → Iron Monkey |

## 9. Do and don't

**Do:**
- State age and “adult woman” or “adult man” in every prompt. Every character is 22 or older.
- Go for sensual glamour of the poster and red-carpet kind: silk, slits, bare shoulders and backs, furs, pearls, smouldering looks, sweat-sheen, tattoos.
- Describe heritage garments and jewellery accurately, worn with pride.
- Keep the rig identical, and keep one tool of the trade in every shot.
- Use the portrait as the identity reference for every later shot.

**Don't:**
- No nudity, lingerie-only looks or explicit poses. Wardrobe malfunctions get a regenerate.
- No real people: no names, no “looks like” a celebrity. Reject any result that reads as a known face.
- No caricature, no sinister-“exotic” framing and no dragon-lady villainy. The Syndicate are glamorous and grieving, not cartoon evil.
- Nothing based on real wartime atrocities. The Iron Lotus is fictional.
- No text, signage, logos, watermarks or frames in the image.
- No real fur or kingfisher feathers called for: say “faux fur” and “kingfisher-blue enamel”.

## 10. Sets: props, toys and environments

These are the mechanical toys of the later pinball era, sculpted as 3D figures free of real-world build constraints, plus the two big paintings. Toys are shot on grey for image-to-3D; environments are lit for texturing.

<!-- SETS:BEGIN (generated from cast.json by tools/artbook/build.mjs) -->

### Jade Dragon Pagoda (toy, 4:3) → `assets/sets/jade-dragon-pagoda.png`

Phase 6 centrepiece toy. The dragon's mouth is a 3-ball lock; releasing it starts dragon-breath multiball.

```text
Photorealistic studio photograph of a premium pinball-machine toy sculpture, about 25 cm tall: a seven-tiered pagoda of carved translucent green jade and red lacquer with upturned gold-leaf eaves and tiny bronze bells hanging from every corner, wrapped by a long sinuous jade dragon whose body spirals up the tiers. The dragon's head crowns the top with open jaws wide enough to swallow three chrome steel balls, glowing amber eyes, gold whiskers and a mane of red silk. At the base, between the dragon's front claws, a lacquered ramp entrance leads inside. Exquisite hand-sculpted detail, crisp edges, satin lacquer and polished jade highlights. Three-quarter view from slightly above, as a player would see it on the playfield. Plain seamless mid-grey background, soft even studio light with a gentle contact shadow, for 3D modelling reference. No text, no logos, no watermark.
```

### Iron Lotus Fortress (toy, 4:3) → `assets/sets/iron-lotus-fortress.png`

Enemy keep. Its petals open like a drawbridge to reveal a furnace-core ball lock.

```text
Photorealistic studio photograph of a premium pinball-machine toy sculpture, about 22 cm tall: a menacing Art Deco fortress of riveted gunmetal iron shaped like a half-closed lotus bud, its eight steel petals hinged at the base so they can fall open like drawbridges, revealing a glowing furnace-red core inside. Brass smokestacks rise from behind the petals, small searchlights sweep from the tips, rows of rivets and soot-darkened seams cover every plate, and tiny iron bomber hangars with open doors ring the base. Weathered metal, oily highlights, faint ember glow from the seams. Three-quarter view from slightly above, as a player would see it on the playfield. Plain seamless mid-grey background, soft even studio light with a gentle contact shadow, for 3D modelling reference. No text, no logos, no watermark.
```

### Bund Clock-Tower Loop (toy, 3:4) → `assets/sets/bund-clock-tower-loop.png`

Orbit loop. A chrome wireform ramp spirals around the tower; completing the loop advances the clock.

```text
Photorealistic studio photograph of a premium pinball-machine toy sculpture, about 30 cm tall: a slender Art Deco clock tower of pale granite with stepped setbacks, bronze window grilles and a gold-trimmed clock face marked only with plain gold batons, no numerals. A gleaming chrome wireform ball ramp spirals twice around the tower from base to crown and exits in a smooth curve, with a single chrome steel ball rolling on it. Small warm-lit windows, a tiny flagless flagpole, green copper patina on the roof cap. Crisp architectural detail, believable scale-model materials. Three-quarter view from slightly above, as a player would see it on the playfield. Plain seamless mid-grey background, soft even studio light with a gentle contact shadow, for 3D modelling reference. No text, no logos, no watermark.
```

### Huangpu Junk (toy, 4:3) → `assets/sets/huangpu-junk.png`

Scoop toy. Balls drop into a hinged hold, and a bronze bow cannon kicks them back out.

```text
Photorealistic studio photograph of a premium pinball-machine toy sculpture, about 24 cm long: a Chinese junk with three ribbed bat-wing sails of deep red canvas, a high carved and lacquered stern painted with gold clouds, a large painted eye on each side of the bow, rope rigging, paper lanterns at the stern, and a hinged opening in the deck that leads down into the hold. A small bronze cannon at the bow is angled forward. Weathered teak, salt-stained hull, tiny brass fittings. The junk sits on a base of sculpted stylised river waves in dark green lacquer. Three-quarter view from slightly above, as a player would see it on the playfield. Plain seamless mid-grey background, soft even studio light with a gentle contact shadow, for 3D modelling reference. No text, no logos, no watermark.
```

### Opera Face-Changer (toy, 1:1) → `assets/sets/opera-face-changer.png`

Mystery award and mode select. The mask face rotates to a new colour to pick the award.

```text
Photorealistic studio photograph of a premium pinball-machine toy sculpture, about 20 cm tall: the head and shoulders of a Sichuan-opera face-changer figure on a carved red-lacquer stage plinth with gold trim. The face is a vivid painted opera mask of red, black and gold, caught mid-change, with the next mask, white and blue, half-revealed as if peeling away. A tall jewelled opera headdress with pompoms and pearls, and a black-and-gold brocade cape with a high stiff collar flaring behind the shoulders. Glossy enamel paint, sculpted silk folds, tiny glass jewels. Three-quarter view from slightly above, as a player would see it on the playfield. Plain seamless mid-grey background, soft even studio light with a gentle contact shadow, for 3D modelling reference. No text, no logos, no watermark.
```

### Rickshaw Runner (toy, 4:3) → `assets/sets/rickshaw-runner.png`

Moving target on a curved track. The passenger seat is a ball saucer.

```text
Photorealistic studio photograph of a premium pinball-machine toy sculpture, about 18 cm long: a gleaming black lacquer rickshaw with a folding hood of red silk lined in gold, tall spoked wooden wheels with brass hubs, two brass carriage lamps and long wooden pulling shafts resting on a small stand. The passenger seat is upholstered in red velvet and dished like a shallow saucer. The rickshaw sits on a short curved section of polished brass rail track set into black lacquer. Fine pinstriping in gold on the body, believable wear on the shafts. Three-quarter view from slightly above, as a player would see it on the playfield. Plain seamless mid-grey background, soft even studio light with a gentle contact shadow, for 3D modelling reference. No text, no logos, no watermark.
```

### Backglass: The Bund Under Siege (environment, 16:9) → `assets/sets/backglass-bund.png`

Backglass background behind the title and the four character frames. Crop 16:9 to 2.06:1.

```text
Photorealistic matte painting for a pinball backglass, wide 16:9: the Shanghai Bund waterfront at night seen from across the river, a row of Art Deco and neoclassical towers with a pyramid-roofed hotel and a clock tower, every window warm with light. Enormous gold Art Deco sunburst rays fan up from behind the skyline into a deep oxblood and lacquer-red sky. Fireworks burst in crimson, gold and jade above the towers, lighting drifting smoke from below, while dark riveted iron bombers in tight formation cross the upper right and searchlights criss-cross the haze. Junks with bat-wing sails and paper lanterns float on the black river, which reflects the lights in long streaks. Keep the upper centre calm and dark for a title, and the lower third darker for portrait frames. Rich contrast, inky blacks, soft halation. No text, no logos, no watermark.
```

### Playfield: Huangpu Ink Mural (environment, 3:4) → `assets/sets/playfield-huangpu-mural.png`

Playfield base texture under the blocks. 3:4 top-down, flat lit, to be tiled under the procedural lacquer.

```text
Top-down orthographic photograph of a lacquered pinball playfield surface, vertical 3:4, perfectly flat with no perspective: deep oxblood-black lacquered wood painted with a traditional ink-wash map of the Huangpu river bending through an old harbour city, soft grey-black ink washes for water and mist, fine brush lines for wharves, bridges and city blocks, small junks in silhouette, and clouds rendered as swirling ink. Gold-leaf Art Deco contour lines follow the river banks, with a faint gold geometric grid across the whole surface. Subtle crackle in the lacquer, gentle depth in the clear coat, evenly lit from directly above, no shadows, no glare, no objects on the surface. High detail, seamless edges. No text, no characters, no compass letters, no logos, no watermark.
```

<!-- SETS:END -->
