# Render configured card rows and local artwork in Godot

Issue #11 tracks the client portion of #10 and covers local presentation of external packs. Players need the same visible cards and identities in Deck Lab and the live tabletop. When artwork is unavailable, they need to know what they are seeing.

## Acceptance

- A seat with two public field rows can see every projected public card exactly once. The two rows have distinct localized labels. Inspection, selection and targeting work for either row. A fixture with six units and three visible hand cards must render all nine.
- Configured ownership holds for opposing seats, team seats, a spectator and replay. Hidden information stays hidden. The existing single battlefield, base, hand and resource summary still work.
- Selecting a card from the catalogue adds a compact inspectable thumbnail to its deck row. Plus and minus still work. Missing files, text-only local images and actual image files are distinguishable in inspection. A missing image must remain playable.
- External card data and media stay local. The public project contains only generic code and synthetic fixtures. No changes to game rules, network protocol, accounts, asset downloads or saved decks. Publish the generic fixes via a reviewed branch and pull request.
