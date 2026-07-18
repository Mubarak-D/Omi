/*
 * Omi — Phase 1 pure game engine.
 *
 * This file contains NO UI code. It is deliberately framework-free and works
 * both in the browser (as the global `OmiEngine`) and under Node (via
 * module.exports) so the same logic can be exercised by the test harness in
 * test/simulate.js. Per the build spec (Section 15) the pure logic and bots
 * are proven with bot-vs-bot simulation BEFORE any UI exists.
 *
 * Turn order is ALWAYS clockwise: nextSeat(N) === (N + 1) % 4. This is defined
 * exactly once (see nextSeat) and never inlined anywhere else.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OmiEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Core vocabulary & constants (Spec Section 1 & 3)
  // ---------------------------------------------------------------------------

  var SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
  var RANKS = ['7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

  // Higher number = stronger card. Never compare ranks as strings.
  var RANK_VALUE = {
    '7': 1, '8': 2, '9': 3, '10': 4, 'J': 5, 'Q': 6, 'K': 7, 'A': 8
  };

  // ---------------------------------------------------------------------------
  // 2. Seating / team helpers (Spec Section 2)
  // ---------------------------------------------------------------------------

  // The ONE next-player helper. Play direction is clockwise. Do not inline +1.
  function nextSeat(seat) {
    return (seat + 1) % 4;
  }

  // Partner sits opposite.
  function partnerSeat(seat) {
    return (seat + 2) % 4;
  }

  // Team A = seats 0 and 2, Team B = seats 1 and 3.
  function teamOf(seat) {
    return (seat === 0 || seat === 2) ? 'teamA' : 'teamB';
  }

  function otherTeam(team) {
    return team === 'teamA' ? 'teamB' : 'teamA';
  }

  // Declarer is the player to the dealer's RIGHT which, at a clockwise table,
  // is the next player in turn order (Spec Section 3, boxed note).
  function declarerFor(dealerSeat) {
    return nextSeat(dealerSeat);
  }

  // ---------------------------------------------------------------------------
  // 3. Cards, deck, shuffle (Spec Section 3)
  // ---------------------------------------------------------------------------

  function makeCard(suit, rank) {
    return { suit: suit, rank: rank };
  }

  function cardId(card) {
    return card.suit + '-' + card.rank;
  }

  function sameCard(a, b) {
    return a.suit === b.suit && a.rank === b.rank;
  }

  // 32 unique cards: 4 suits x 8 ranks. No jokers, no low cards.
  function buildDeck() {
    var deck = [];
    for (var s = 0; s < SUITS.length; s++) {
      for (var r = 0; r < RANKS.length; r++) {
        deck.push(makeCard(SUITS[s], RANKS[r]));
      }
    }
    return deck;
  }

  // A tiny seedable PRNG (mulberry32) so tests can be deterministic. In the
  // real game we pass Math.random.
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Proper Fisher-Yates. NOT array.sort(random) — that is biased.
  function shuffle(deck, rng) {
    rng = rng || Math.random;
    var out = deck.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // 4. Dealing — two parts (Spec Section 3)
  // ---------------------------------------------------------------------------
  //
  // dealFirstFour: deal 4 cards to each seat from the top of the deck. Returns
  // { hands, rest } where `rest` is the undealt remainder (16 cards). The
  // declarer chooses trump seeing ONLY these 4.
  //
  // dealRemaining: append the next 4 cards to each seat's hand so everyone ends
  // with 8. Returns the completed hands.

  function dealFirstFour(deck) {
    var hands = { 0: [], 1: [], 2: [], 3: [] };
    var idx = 0;
    for (var round = 0; round < 4; round++) {
      for (var seat = 0; seat < 4; seat++) {
        hands[seat].push(deck[idx++]);
      }
    }
    return { hands: hands, rest: deck.slice(idx) };
  }

  function dealRemaining(hands, rest) {
    var idx = 0;
    for (var round = 0; round < 4; round++) {
      for (var seat = 0; seat < 4; seat++) {
        hands[seat].push(rest[idx++]);
      }
    }
    return hands;
  }

  // ---------------------------------------------------------------------------
  // 5. Legality — the single source of truth for both human and bots
  //    (Spec Section 5 ENFORCEMENT)
  // ---------------------------------------------------------------------------
  //
  // ledSuit === null/undefined means this player is LEADING → any card is legal.
  // Otherwise a player MUST follow the led suit if they hold any of it.

  function hasSuit(hand, suit) {
    for (var i = 0; i < hand.length; i++) {
      if (hand[i].suit === suit) return true;
    }
    return false;
  }

  function getLegalMoves(hand, ledSuit) {
    if (ledSuit === null || ledSuit === undefined) {
      return hand.slice();
    }
    if (hasSuit(hand, ledSuit)) {
      return hand.filter(function (c) { return c.suit === ledSuit; });
    }
    return hand.slice();
  }

  function isLegalMove(hand, ledSuit, card) {
    var legal = getLegalMoves(hand, ledSuit);
    for (var i = 0; i < legal.length; i++) {
      if (sameCard(legal[i], card)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 6. Trick resolution (Spec Section 5)
  // ---------------------------------------------------------------------------
  //
  // trick: array of { seat, card } in play order (1..4 entries). Works on a
  // partial trick too, which the bots rely on for "who is currently winning".
  //
  // Rule: if any trump present -> highest trump wins. Else -> highest card whose
  // suit === ledSuit wins. Cards of other side suits (discards) can NEVER win.

  function trickWinner(trick, trumpSuit, ledSuit) {
    if (!trick || trick.length === 0) return null;

    var trumps = trick.filter(function (e) { return e.card.suit === trumpSuit; });
    var contenders;
    if (trumps.length > 0) {
      contenders = trumps;
    } else {
      contenders = trick.filter(function (e) { return e.card.suit === ledSuit; });
    }
    // ledSuit should always be the suit of the first card, so contenders is
    // never empty in a well-formed trick, but guard anyway.
    if (contenders.length === 0) contenders = trick.slice();

    var best = contenders[0];
    for (var i = 1; i < contenders.length; i++) {
      if (RANK_VALUE[contenders[i].card.rank] > RANK_VALUE[best.card.rank]) {
        best = contenders[i];
      }
    }
    return best.seat;
  }

  // ---------------------------------------------------------------------------
  // 7. Round scoring (Spec Section 6)
  // ---------------------------------------------------------------------------
  //
  // Returns { award: {teamA, teamB}, newBonusPending, resultType }.
  // Tokens are only ever added (monotonic non-decreasing) — never subtracted.
  //
  // Kapothi note: the "Call Kapothi" mechanism exists only for the DECLARING
  // team (Spec Section 6 sub-rule + Section 8). If the NON-declaring team
  // sweeps all 8, Rule 1 ("all 8 by one team = 3 tokens") applies with no call
  // requirement, because they have no way to announce. This is the documented
  // interpretation of the sweep case that Rule 3 explicitly carves out.

  function scoreRound(tricksWon, declaringTeam, kapothiCalled, kapothiCallingTeam, bonusPending) {
    var nonDeclaring = otherTeam(declaringTeam);
    var dt = tricksWon[declaringTeam];
    var ndt = tricksWon[nonDeclaring];

    if (dt + ndt !== 8) {
      throw new Error('scoreRound: tricks must total 8, got ' + dt + '+' + ndt);
    }

    var award = { teamA: 0, teamB: 0 };
    var resultType;

    if (dt === 8) {
      // Declaring team swept. 3 only if THEY called Kapothi by trick 5.
      if (kapothiCalled && kapothiCallingTeam === declaringTeam) {
        award[declaringTeam] = 3;
        resultType = 'kapothi_declaring';
      } else {
        award[declaringTeam] = 1; // forfeited bonus -> normal strong win
        resultType = 'sweep_uncalled';
      }
    } else if (ndt === 8) {
      // Non-declaring team swept all 8 -> Kapothi (3), no call mechanism exists.
      award[nonDeclaring] = 3;
      resultType = 'kapothi_nondeclaring';
    } else if (dt >= 5) {
      // Declaring team won 5, 6, or 7.
      award[declaringTeam] = 1;
      resultType = 'declaring_win';
    } else if (dt === 4 && ndt === 4) {
      // 4-4 tie: nobody scores, bonus becomes pending.
      resultType = 'tie';
    } else {
      // Declaring team won 4 or fewer AND other team did not sweep -> they won
      // 5, 6, or 7. Non-declaring team scores 2.
      award[nonDeclaring] = 2;
      resultType = 'nondeclaring_win';
    }

    var isTie = (dt === 4 && ndt === 4);

    // Apply a bonus that was pending from a PRIOR 4-4 tie: whichever team won
    // more than 4 tricks this round gets +1. In a decisive round exactly one
    // team can be >4.
    if (bonusPending) {
      if (tricksWon.teamA > 4) award.teamA += 1;
      else if (tricksWon.teamB > 4) award.teamB += 1;
      // If neither is >4 (this round is also a tie) the bonus stays pending.
    }

    // A fresh or carried tie leaves the bonus pending; any decisive round
    // consumes/clears it.
    var newBonusPending = isTie ? true : false;

    return {
      award: award,
      newBonusPending: newBonusPending,
      resultType: resultType
    };
  }

  // ---------------------------------------------------------------------------
  // 8. Bot AI (Spec Section 8)
  // ---------------------------------------------------------------------------

  function highCardBonus(rank) {
    if (rank === 'A') return 3;
    if (rank === 'K') return 2;
    if (rank === 'Q') return 1;
    return 0;
  }

  function cardsOfSuit(hand, suit) {
    return hand.filter(function (c) { return c.suit === suit; });
  }

  function highestCard(cards) {
    if (cards.length === 0) return null;
    var best = cards[0];
    for (var i = 1; i < cards.length; i++) {
      if (RANK_VALUE[cards[i].rank] > RANK_VALUE[best.rank]) best = cards[i];
    }
    return best;
  }

  function lowestCard(cards) {
    if (cards.length === 0) return null;
    var best = cards[0];
    for (var i = 1; i < cards.length; i++) {
      if (RANK_VALUE[cards[i].rank] < RANK_VALUE[best.rank]) best = cards[i];
    }
    return best;
  }

  // Choose trump from the bot's first 4 cards.
  function botChooseTrump(firstFour) {
    var best = null;
    for (var s = 0; s < SUITS.length; s++) {
      var suit = SUITS[s];
      var cards = cardsOfSuit(firstFour, suit);
      var score = cards.length;
      var topRank = 0;
      for (var i = 0; i < cards.length; i++) {
        score += highCardBonus(cards[i].rank);
        if (RANK_VALUE[cards[i].rank] > topRank) topRank = RANK_VALUE[cards[i].rank];
      }
      var candidate = { suit: suit, score: score, count: cards.length, top: topRank };
      if (best === null || betterTrump(candidate, best)) {
        best = candidate;
      }
    }
    return best.suit;
  }

  // Tie-break: higher score, then more cards, then higher single card.
  function betterTrump(a, b) {
    if (a.score !== b.score) return a.score > b.score;
    if (a.count !== b.count) return a.count > b.count;
    return a.top > b.top;
  }

  // The seat currently winning a partial/complete trick.
  function currentWinnerSeat(trickSoFar, trumpSuit, ledSuit) {
    return trickWinner(trickSoFar, trumpSuit, ledSuit);
  }

  // Would playing `card` make `seat` the winner of the trick as it stands
  // (trickSoFar + this card)? Used for "can I beat the current best?".
  function cardWouldWin(trickSoFar, card, seat, trumpSuit, ledSuit) {
    var hypothetical = trickSoFar.concat([{ seat: seat, card: card }]);
    var effectiveLed = ledSuit;
    if (effectiveLed === null || effectiveLed === undefined) {
      // This card is leading; it defines the led suit and trivially "wins".
      effectiveLed = card.suit;
    }
    return trickWinner(hypothetical, trumpSuit, effectiveLed) === seat;
  }

  // Pick the lowest-ranked legal card that would win; null if none win.
  function lowestWinningCard(legalCards, trickSoFar, seat, trumpSuit, ledSuit) {
    var winners = legalCards.filter(function (c) {
      return cardWouldWin(trickSoFar, c, seat, trumpSuit, ledSuit);
    });
    return winners.length ? lowestCard(winners) : null;
  }

  // The bot's weakest side suit (non-trump suit it holds), for discarding.
  function weakestSideSuitCard(hand, trumpSuit) {
    var bySuit = {};
    for (var i = 0; i < hand.length; i++) {
      var c = hand[i];
      if (c.suit === trumpSuit) continue;
      if (!bySuit[c.suit]) bySuit[c.suit] = [];
      bySuit[c.suit].push(c);
    }
    var suits = Object.keys(bySuit);
    if (suits.length === 0) return lowestCard(hand); // only trumps left
    // Weakest = fewest cards, then lowest top card.
    suits.sort(function (a, b) {
      if (bySuit[a].length !== bySuit[b].length) return bySuit[a].length - bySuit[b].length;
      return RANK_VALUE[highestCard(bySuit[a]).rank] - RANK_VALUE[highestCard(bySuit[b]).rank];
    });
    return lowestCard(bySuit[suits[0]]);
  }

  // Main bot move selection. `ctx` carries what the bot can legitimately see.
  //   ctx = { hand, trickSoFar, ledSuit, trumpSuit, seat }
  function botChooseCard(ctx) {
    var hand = ctx.hand;
    var trumpSuit = ctx.trumpSuit;
    var ledSuit = ctx.ledSuit;
    var trickSoFar = ctx.trickSoFar || [];
    var seat = ctx.seat;
    var legal = getLegalMoves(hand, ledSuit);

    if (legal.length === 1) return legal[0];

    var leading = (trickSoFar.length === 0);

    if (leading) {
      // Lead the highest card of the longest non-trump suit; save trumps.
      var bySuit = {};
      for (var i = 0; i < hand.length; i++) {
        var c = hand[i];
        if (c.suit === trumpSuit) continue;
        if (!bySuit[c.suit]) bySuit[c.suit] = [];
        bySuit[c.suit].push(c);
      }
      var sideSuits = Object.keys(bySuit);
      if (sideSuits.length === 0) {
        // Only trumps: lead the highest trump.
        return highestCard(hand);
      }
      sideSuits.sort(function (a, b) {
        if (bySuit[b].length !== bySuit[a].length) return bySuit[b].length - bySuit[a].length;
        return RANK_VALUE[highestCard(bySuit[b]).rank] - RANK_VALUE[highestCard(bySuit[a]).rank];
      });
      return highestCard(bySuit[sideSuits[0]]);
    }

    var winnerSeat = currentWinnerSeat(trickSoFar, trumpSuit, ledSuit);
    var partnerWinning = (winnerSeat === partnerSeat(seat));
    var canFollow = hasSuit(hand, ledSuit);

    if (canFollow) {
      var ledCards = legal; // when following, legal === led-suit cards
      if (partnerWinning) {
        return lowestCard(ledCards); // let partner win, dump low
      }
      var win = lowestWinningCard(ledCards, trickSoFar, seat, trumpSuit, ledSuit);
      if (win) return win;
      return lowestCard(ledCards); // can't win, dump lowest led-suit card
    }

    // Cannot follow led suit.
    var trumps = cardsOfSuit(hand, trumpSuit);
    if (trumps.length > 0 && !partnerWinning) {
      var trumpWin = lowestWinningCard(trumps, trickSoFar, seat, trumpSuit, ledSuit);
      if (trumpWin) return trumpWin;
    }
    // Otherwise discard the lowest card of the weakest side suit.
    return weakestSideSuitCard(hand, trumpSuit);
  }

  // Conservative bot Kapothi decision (Spec Section 8). Only call if the
  // declaring team has swept every trick so far, it is trick <= 5, and the bot
  // holds the top outstanding trumps. When unsure, do NOT call.
  //   ctx = { hand, trumpSuit, trickNumber, declaringTeam, botSeat,
  //           tricksWon, playedCards }
  function botShouldCallKapothi(ctx) {
    if (teamOf(ctx.botSeat) !== ctx.declaringTeam) return false;
    if (ctx.trickNumber > 5) return false;

    // Declaring team must have won every completed trick so far.
    var completed = ctx.tricksWon.teamA + ctx.tricksWon.teamB;
    if (ctx.tricksWon[ctx.declaringTeam] !== completed) return false;

    // Determine outstanding trumps (not yet played and not in bot's hand seen
    // by others). We consider trumps still live = all trumps minus played.
    var playedIds = {};
    (ctx.playedCards || []).forEach(function (c) { playedIds[cardId(c)] = true; });
    var liveTrumps = [];
    for (var r = 0; r < RANKS.length; r++) {
      var card = makeCard(ctx.trumpSuit, RANKS[r]);
      if (!playedIds[cardId(card)]) liveTrumps.push(card);
    }
    // Sort live trumps high -> low.
    liveTrumps.sort(function (a, b) { return RANK_VALUE[b.rank] - RANK_VALUE[a.rank]; });

    var handIds = {};
    ctx.hand.forEach(function (c) { handIds[cardId(c)] = true; });

    // Require the bot to hold the top 2 outstanding trumps (or all of them if
    // fewer than 2 remain). Conservative on purpose.
    var need = Math.min(2, liveTrumps.length);
    for (var i = 0; i < need; i++) {
      if (!handIds[cardId(liveTrumps[i])]) return false;
    }
    // And require a genuinely trump-heavy hand.
    var trumpsInHand = cardsOfSuit(ctx.hand, ctx.trumpSuit).length;
    return trumpsInHand >= 3;
  }

  // ---------------------------------------------------------------------------
  // 9. Public API
  // ---------------------------------------------------------------------------

  return {
    SUITS: SUITS,
    RANKS: RANKS,
    RANK_VALUE: RANK_VALUE,

    nextSeat: nextSeat,
    partnerSeat: partnerSeat,
    teamOf: teamOf,
    otherTeam: otherTeam,
    declarerFor: declarerFor,

    makeCard: makeCard,
    cardId: cardId,
    sameCard: sameCard,
    buildDeck: buildDeck,
    mulberry32: mulberry32,
    shuffle: shuffle,

    dealFirstFour: dealFirstFour,
    dealRemaining: dealRemaining,

    hasSuit: hasSuit,
    getLegalMoves: getLegalMoves,
    isLegalMove: isLegalMove,

    trickWinner: trickWinner,
    scoreRound: scoreRound,

    botChooseTrump: botChooseTrump,
    botChooseCard: botChooseCard,
    botShouldCallKapothi: botShouldCallKapothi,
    currentWinnerSeat: currentWinnerSeat,
    cardWouldWin: cardWouldWin,
    highestCard: highestCard,
    lowestCard: lowestCard
  };
});
