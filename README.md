# Omi — Phase 1 (single-player browser game)

A single-player, in-browser [Omi](https://en.wikipedia.org/wiki/Omi_\(card_game\))
game: one human plays with three computer-controlled players. No server, no
login, no build step. Everything runs client-side; open the URL and play.

Built to the Phase 1 spec (`OMI_PHASE1_SPEC.md`).

## Run it

Just open `index.html` in a browser — or serve the folder statically:

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

Progress (in-match state, settings, unlocked card backs) is saved to
`localStorage`, so a refresh mid-match resumes via **Continue Match**.

## Project layout

```
index.html            Page shell + screens
css/styles.css        Mobile-first portrait styling
js/engine.js          Pure game logic + bot AI (UMD: browser + Node)
js/strings.js         All user-facing text (i18n-ready; English for Phase 1)
js/ui.js              State object, turn/flow loop, rendering, ad stubs, persistence
test/simulate.js      Node test harness (unit assertions + bot-vs-bot soak)
test/browser_playthrough.js   Headless-browser end-to-end test
```

The engine is UI-free and framework-free. Per the spec's build order, the pure
logic and bots were proven with bot-vs-bot simulation before any UI existed.

## Tests

```bash
node test/simulate.js            # ~142k assertions, 600 full bot-vs-bot rounds
node test/browser_playthrough.js # full UI match + reward flows + refresh restore
```

`test/simulate.js` covers the Section 14 checklist as assertions: deck/shuffle,
two-part deal, follow-suit legality, trick resolution (incl. a high side-suit
discard losing), clockwise turn order, every scoring branch, monotonic tokens,
match-end at targets 5 and 10, and the card-conservation invariant after every
single action across many complete matches.

`test/browser_playthrough.js` drives the real DOM: an autonomous full match
(via a test-only `?auto=1&fast=1` mode that only shrinks the animation delays),
follow-suit dimming, the refresh-mid-match restore, and all three rewarded-ad
flows — verifying a reward is granted only on full ad completion, never on an
early close.

## Notable rule decisions

- **Play direction is clockwise**, `nextSeat(N) = (N+1) % 4`, defined once and
  never inlined. Declarer = the player to the dealer's right = `(dealer+1)%4`.
- **Two-part deal**: 4 cards → declarer picks trump → 4 more cards.
- **Kapothi is "soft"** (Phase 1): the declaring team must tap **Call Kapothi**
  on/before trick 5 to earn 3 tokens for a sweep; an unannounced sweep scores
  the normal 1 token. No hard cutoff, no penalty for a failed call.
- **Non-declaring sweep**: if the non-declaring team wins all 8 tricks it scores
  3 tokens (Kapothi, Rule 1). The "Call Kapothi" announcement requirement is a
  declaring-team mechanism — the non-declaring team has no way to announce, so
  the sweep is not gated on a call. (This is the documented reading of the
  sweep case that scoring Rule 3 explicitly carves out.)
- **Tokens never decrease.** A team's token count is monotonically
  non-decreasing.

## Out of scope for Phase 1

Multiplayer/websockets, accounts/cloud save, chat, a real ad SDK (the ad is a
3-second stub behind a single `playRewardedAd(onComplete, onSkip)` function),
and the authentic hard-cutoff Kapothi variant.
