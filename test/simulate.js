/*
 * Omi — Phase 1 test harness (Spec Sections 14 & 15).
 *
 * Run with:  node test/simulate.js
 *
 * Proves the pure engine + bots BEFORE any UI exists: unit assertions for
 * every checklist item, plus a full bot-vs-bot simulation of many complete
 * matches with the card-conservation invariant checked after every action.
 *
 * Exit code is non-zero if any assertion fails.
 */

var E = require('../js/engine.js');

var passed = 0;
var failed = 0;

function ok(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.error('  FAIL: ' + msg); }
}

function eq(a, b, msg) {
  ok(a === b, msg + ' (expected ' + b + ', got ' + a + ')');
}

function section(name) {
  console.log('\n== ' + name + ' ==');
}

// ---------------------------------------------------------------------------
// 1. Deck & shuffle
// ---------------------------------------------------------------------------
section('1. Deck & Fisher-Yates shuffle');
(function () {
  var deck = E.buildDeck();
  eq(deck.length, 32, 'deck has 32 cards');
  var ids = {};
  deck.forEach(function (c) { ids[E.cardId(c)] = (ids[E.cardId(c)] || 0) + 1; });
  var unique = Object.keys(ids).length;
  eq(unique, 32, 'all 32 cards unique');
  var dupes = Object.keys(ids).filter(function (k) { return ids[k] > 1; });
  eq(dupes.length, 0, 'no duplicate cards');
  // No low cards, no jokers.
  var badRank = deck.some(function (c) { return E.RANK_VALUE[c.rank] === undefined; });
  ok(!badRank, 'every card has a valid rank');

  // Shuffle preserves the multiset and is deterministic under a seeded RNG.
  var rng = E.mulberry32(12345);
  var s1 = E.shuffle(deck, rng);
  eq(s1.length, 32, 'shuffle keeps 32 cards');
  var s1ids = {};
  s1.forEach(function (c) { s1ids[E.cardId(c)] = true; });
  eq(Object.keys(s1ids).length, 32, 'shuffle keeps all cards unique');

  // Statistical smoke test: shuffle should move cards around (not identity).
  var moved = 0;
  var s2 = E.shuffle(deck, E.mulberry32(999));
  for (var i = 0; i < 32; i++) if (!E.sameCard(deck[i], s2[i])) moved++;
  ok(moved > 20, 'shuffle actually reorders cards (' + moved + '/32 moved)');
})();

// ---------------------------------------------------------------------------
// 2. Two-part deal
// ---------------------------------------------------------------------------
section('2. Two-part deal');
(function () {
  var deck = E.shuffle(E.buildDeck(), E.mulberry32(7));
  var first = E.dealFirstFour(deck);
  for (var seat = 0; seat < 4; seat++) {
    eq(first.hands[seat].length, 4, 'seat ' + seat + ' holds 4 after first deal');
  }
  eq(first.rest.length, 16, '16 cards remain undealt for the trump decision');

  // Declarer chooses trump seeing only 4 (we simply confirm the choice is a
  // valid suit derived from the 4-card hand).
  var trump = E.botChooseTrump(first.hands[E.declarerFor(0)]);
  ok(E.SUITS.indexOf(trump) >= 0, 'trump is a valid suit chosen from 4 cards');

  var full = E.dealRemaining(first.hands, first.rest);
  for (var s = 0; s < 4; s++) {
    eq(full[s].length, 8, 'seat ' + s + ' holds 8 after second deal');
  }
  // Conservation: 32 distinct cards across the 4 hands.
  var all = {};
  for (var s2 = 0; s2 < 4; s2++) full[s2].forEach(function (c) { all[E.cardId(c)] = true; });
  eq(Object.keys(all).length, 32, 'all 32 cards accounted for across hands');
})();

// ---------------------------------------------------------------------------
// 3. Follow-suit legality
// ---------------------------------------------------------------------------
section('3. Follow-suit rule');
(function () {
  var hand = [
    E.makeCard('hearts', 'A'), E.makeCard('hearts', '9'),
    E.makeCard('spades', 'K'), E.makeCard('clubs', '7')
  ];
  // Holds the led suit -> only led-suit cards are legal.
  var legal = E.getLegalMoves(hand, 'hearts');
  eq(legal.length, 2, 'must follow hearts: exactly 2 legal cards');
  ok(legal.every(function (c) { return c.suit === 'hearts'; }), 'all legal cards are hearts');
  ok(!E.isLegalMove(hand, 'hearts', E.makeCard('spades', 'K')), 'off-suit spade is illegal while holding hearts');

  // No led suit in hand -> anything is legal.
  var legal2 = E.getLegalMoves(hand, 'diamonds');
  eq(legal2.length, 4, 'void in led suit: all 4 cards legal');

  // Leading -> anything is legal.
  var legal3 = E.getLegalMoves(hand, null);
  eq(legal3.length, 4, 'leading: all cards legal');
})();

// ---------------------------------------------------------------------------
// 4. Trick winner logic
// ---------------------------------------------------------------------------
section('4. Trick winner');
(function () {
  var trump = 'spades';

  // No trump played: highest led-suit card wins; a high discard loses.
  var t1 = [
    { seat: 0, card: E.makeCard('hearts', '7') },   // led suit, low
    { seat: 1, card: E.makeCard('diamonds', 'A') }, // discard Ace of side suit
    { seat: 2, card: E.makeCard('hearts', '9') },   // led suit, higher
    { seat: 3, card: E.makeCard('clubs', 'A') }     // discard Ace of side suit
  ];
  eq(E.trickWinner(t1, trump, 'hearts'), 2, 'highest LED-suit card wins; side-suit Aces lose');

  // Trump beats everything non-trump.
  var t2 = [
    { seat: 0, card: E.makeCard('hearts', 'A') },
    { seat: 1, card: E.makeCard('spades', '7') },   // low trump
    { seat: 2, card: E.makeCard('hearts', 'K') },
    { seat: 3, card: E.makeCard('diamonds', 'A') }
  ];
  eq(E.trickWinner(t2, trump, 'hearts'), 1, 'a single low trump beats non-trump aces');

  // Among trumps, highest trump wins.
  var t3 = [
    { seat: 0, card: E.makeCard('spades', '9') },
    { seat: 1, card: E.makeCard('spades', 'J') },
    { seat: 2, card: E.makeCard('spades', 'A') },
    { seat: 3, card: E.makeCard('spades', 'K') }
  ];
  eq(E.trickWinner(t3, trump, 'spades'), 2, 'highest trump wins among trumps');

  // Led suit IS the trump suit — still highest wins.
  var t4 = [
    { seat: 0, card: E.makeCard('spades', '7') },
    { seat: 1, card: E.makeCard('hearts', 'A') },
    { seat: 2, card: E.makeCard('spades', '8') },
    { seat: 3, card: E.makeCard('hearts', 'K') }
  ];
  eq(E.trickWinner(t4, 'spades', 'spades'), 2, 'when trump is led, highest trump still wins');
})();

// ---------------------------------------------------------------------------
// 5. Clockwise turn order
// ---------------------------------------------------------------------------
section('5. Turn order is clockwise');
(function () {
  eq(E.nextSeat(0), 1, 'next after 0 is 1');
  eq(E.nextSeat(1), 2, 'next after 1 is 2');
  eq(E.nextSeat(2), 3, 'next after 2 is 3');
  eq(E.nextSeat(3), 0, 'next after 3 wraps to 0');
  eq(E.partnerSeat(0), 2, 'partner of 0 is 2');
  eq(E.partnerSeat(1), 3, 'partner of 1 is 3');
  eq(E.declarerFor(0), 1, "declarer for dealer 0 is dealer's right = seat 1");
  eq(E.declarerFor(3), 0, 'declarer for dealer 3 is seat 0');
  eq(E.teamOf(0), 'teamA', 'seat 0 is team A');
  eq(E.teamOf(1), 'teamB', 'seat 1 is team B');
})();

// ---------------------------------------------------------------------------
// 6. Scoring branches
// ---------------------------------------------------------------------------
section('6. Round scoring (all branches)');
(function () {
  // Declaring team (A, declarer seat 0) wins 5-7 -> 1 token.
  var r1 = E.scoreRound({ teamA: 6, teamB: 2 }, 'teamA', false, null, false);
  eq(r1.award.teamA, 1, 'declaring team 6 tricks -> 1 token');
  eq(r1.award.teamB, 0, 'other team 0 tokens');

  // Non-declaring team wins 5-7 -> 2 tokens.
  var r2 = E.scoreRound({ teamA: 3, teamB: 5 }, 'teamA', false, null, false);
  eq(r2.award.teamB, 2, 'non-declaring team 5 tricks -> 2 tokens');
  eq(r2.award.teamA, 0, 'declaring team 0 tokens');

  // Sweep with Kapothi called -> 3 tokens.
  var r3 = E.scoreRound({ teamA: 8, teamB: 0 }, 'teamA', true, 'teamA', false);
  eq(r3.award.teamA, 3, 'sweep + Kapothi called by declaring team -> 3 tokens');

  // Sweep WITHOUT calling Kapothi -> only 1 token.
  var r4 = E.scoreRound({ teamA: 8, teamB: 0 }, 'teamA', false, null, false);
  eq(r4.award.teamA, 1, 'sweep but Kapothi NOT called -> 1 token only');

  // Non-declaring team sweeps -> 3 tokens (documented interpretation).
  var r5 = E.scoreRound({ teamA: 0, teamB: 8 }, 'teamA', false, null, false);
  eq(r5.award.teamB, 3, 'non-declaring sweep -> 3 tokens (Kapothi, no call needed)');
  eq(r5.award.teamA, 0, 'declaring team 0 tokens on being swept');

  // 4-4 tie -> 0 tokens, bonus pending.
  var r6 = E.scoreRound({ teamA: 4, teamB: 4 }, 'teamA', false, null, false);
  eq(r6.award.teamA, 0, '4-4 tie -> declaring 0 tokens');
  eq(r6.award.teamB, 0, '4-4 tie -> other 0 tokens');
  eq(r6.newBonusPending, true, '4-4 tie sets bonusPending');

  // Next round after a tie: winner of >4 tricks gets +1.
  var r7 = E.scoreRound({ teamA: 6, teamB: 2 }, 'teamA', false, null, true);
  eq(r7.award.teamA, 2, 'declaring 6 tricks + pending bonus -> 1 + 1 = 2 tokens');
  eq(r7.newBonusPending, false, 'bonus consumed after a decisive round');

  // Pending bonus for the non-declaring winner too.
  var r8 = E.scoreRound({ teamA: 2, teamB: 6 }, 'teamA', false, null, true);
  eq(r8.award.teamB, 3, 'non-declaring 6 tricks + pending bonus -> 2 + 1 = 3 tokens');

  // Tie again carries the bonus forward.
  var r9 = E.scoreRound({ teamA: 4, teamB: 4 }, 'teamA', false, null, true);
  eq(r9.newBonusPending, true, 'a second consecutive tie carries the bonus forward');
  eq(r9.award.teamA + r9.award.teamB, 0, 'no tokens on the carrying tie');
})();

// 6b. Tokens never decrease — checked structurally: scoreRound only ever
// returns non-negative awards.
section('6b. Tokens never decrease');
(function () {
  var configs = [
    [{ teamA: 8, teamB: 0 }, 'teamA'], [{ teamA: 0, teamB: 8 }, 'teamA'],
    [{ teamA: 7, teamB: 1 }, 'teamB'], [{ teamA: 4, teamB: 4 }, 'teamB'],
    [{ teamA: 5, teamB: 3 }, 'teamA'], [{ teamA: 1, teamB: 7 }, 'teamA']
  ];
  var allNonNeg = true;
  configs.forEach(function (c) {
    [true, false].forEach(function (bonus) {
      var r = E.scoreRound(c[0], c[1], false, null, bonus);
      if (r.award.teamA < 0 || r.award.teamB < 0) allNonNeg = false;
    });
  });
  ok(allNonNeg, 'no scoring branch ever yields a negative award');
})();

// ---------------------------------------------------------------------------
// A full-match simulator used by checklist items 7 & 10.
// ---------------------------------------------------------------------------
function assertConservation(hands, currentTrick, collectedCount, tag) {
  var seen = {};
  var total = 0;
  var dupe = false;
  function add(c) {
    if (seen[E.cardId(c)]) dupe = true;
    seen[E.cardId(c)] = true;
    total++;
  }
  for (var s = 0; s < 4; s++) hands[s].forEach(add);
  currentTrick.forEach(function (e) { add(e.card); });
  total += collectedCount;
  ok(!dupe, tag + ': no card appears twice');
  eq(total, 32, tag + ': 32 cards conserved');
}

// Play one complete round with 4 bots. dealerSeat drives declarer. Returns the
// scoring result plus the final tricksWon so callers can assert totals.
function playBotRound(dealerSeat, bonusPending, rng, invariantTag) {
  var deck = E.shuffle(E.buildDeck(), rng);
  var first = E.dealFirstFour(deck);
  var declarerSeat = E.declarerFor(dealerSeat);
  var trumpSuit = E.botChooseTrump(first.hands[declarerSeat]);
  var hands = E.dealRemaining(first.hands, first.rest);

  var tricksWon = { teamA: 0, teamB: 0 };
  var collected = 0;
  var playedCards = [];
  var leaderSeat = declarerSeat;
  var declaringTeam = E.teamOf(declarerSeat);
  var kapothiCalled = false;
  var kapothiCallingTeam = null;

  for (var trickNumber = 1; trickNumber <= 8; trickNumber++) {
    var trick = [];
    var ledSuit = null;
    var seat = leaderSeat;

    // Bots on the declaring team may decide to call Kapothi at the START of
    // the trick (on/before trick 5).
    if (!kapothiCalled) {
      for (var k = 0; k < 4; k++) {
        var cand = (leaderSeat + k) % 4;
        if (E.botShouldCallKapothi({
          hand: hands[cand], trumpSuit: trumpSuit, trickNumber: trickNumber,
          declaringTeam: declaringTeam, botSeat: cand, tricksWon: tricksWon,
          playedCards: playedCards
        })) {
          kapothiCalled = true;
          kapothiCallingTeam = declaringTeam;
          break;
        }
      }
    }

    for (var p = 0; p < 4; p++) {
      var card = E.botChooseCard({
        hand: hands[seat], trickSoFar: trick, ledSuit: ledSuit,
        trumpSuit: trumpSuit, seat: seat
      });
      ok(E.isLegalMove(hands[seat], ledSuit, card),
        invariantTag + ' T' + trickNumber + ': bot at seat ' + seat + ' played a legal card');
      // Remove from hand.
      var removed = false;
      for (var h = 0; h < hands[seat].length; h++) {
        if (E.sameCard(hands[seat][h], card)) { hands[seat].splice(h, 1); removed = true; break; }
      }
      ok(removed, invariantTag + ': played card was actually in hand');
      if (ledSuit === null) ledSuit = card.suit;
      trick.push({ seat: seat, card: card });
      assertConservation(hands, trick, collected, invariantTag + ' mid-trick');
      seat = E.nextSeat(seat);
    }

    var winner = E.trickWinner(trick, trumpSuit, ledSuit);
    tricksWon[E.teamOf(winner)]++;
    trick.forEach(function (e) { playedCards.push(e.card); });
    collected += 4;
    leaderSeat = winner; // winner leads next
    assertConservation(hands, [], collected, invariantTag + ' post-trick');
  }

  eq(tricksWon.teamA + tricksWon.teamB, 8, invariantTag + ': tricks total 8');

  var result = E.scoreRound(tricksWon, declaringTeam, kapothiCalled, kapothiCallingTeam, bonusPending);
  return { result: result, tricksWon: tricksWon, declaringTeam: declaringTeam };
}

// ---------------------------------------------------------------------------
// 7. Match ends exactly at the chosen target (both 5 and 10)
// ---------------------------------------------------------------------------
section('7. Match win condition');
function playBotMatch(target, seed) {
  var rng = E.mulberry32(seed);
  var tokens = { teamA: 0, teamB: 0 };
  var bonusPending = false;
  var dealerSeat = 0;
  var rounds = 0;
  var prevTokens;
  while (true) {
    rounds++;
    prevTokens = { teamA: tokens.teamA, teamB: tokens.teamB };
    var r = playBotRound(dealerSeat, bonusPending, rng, 'match(target=' + target + ')');
    tokens.teamA += r.result.award.teamA;
    tokens.teamB += r.result.award.teamB;
    bonusPending = r.result.newBonusPending;
    // Tokens are monotonic.
    ok(tokens.teamA >= prevTokens.teamA && tokens.teamB >= prevTokens.teamB,
      'tokens never decreased this round');
    if (tokens.teamA >= target || tokens.teamB >= target) {
      // Tiebreaker: if exactly equal, keep playing.
      if (tokens.teamA === tokens.teamB) { dealerSeat = E.nextSeat(dealerSeat); continue; }
      break;
    }
    dealerSeat = E.nextSeat(dealerSeat);
    if (rounds > 500) { ok(false, 'match failed to terminate'); break; }
  }
  var winner = tokens.teamA > tokens.teamB ? 'teamA' : 'teamB';
  ok(tokens[winner] >= target, 'winner reached the target of ' + target);
  return { tokens: tokens, rounds: rounds, winner: winner };
}
(function () {
  for (var seed = 1; seed <= 20; seed++) {
    var m5 = playBotMatch(5, seed * 13);
    ok(m5.tokens.teamA >= 5 || m5.tokens.teamB >= 5, 'target 5 match (seed ' + seed + ') reached target');
    var m10 = playBotMatch(10, seed * 29);
    ok(m10.tokens.teamA >= 10 || m10.tokens.teamB >= 10, 'target 10 match (seed ' + seed + ') reached target');
  }
})();

// ---------------------------------------------------------------------------
// 10. Card conservation across many full matches (soak test)
// ---------------------------------------------------------------------------
section('10. Full bot-vs-bot soak (invariants hold across many rounds)');
(function () {
  var totalRounds = 0;
  var kapothis = 0;
  var ties = 0;
  for (var seed = 1; seed <= 50; seed++) {
    var rng = E.mulberry32(seed * 101 + 7);
    var bonusPending = false;
    var dealerSeat = seed % 4;
    for (var round = 0; round < 12; round++) {
      var r = playBotRound(dealerSeat, bonusPending, rng, 'soak');
      bonusPending = r.result.newBonusPending;
      if (r.result.resultType === 'tie') ties++;
      if (r.result.resultType.indexOf('kapothi') === 0) kapothis++;
      dealerSeat = E.nextSeat(dealerSeat);
      totalRounds++;
    }
  }
  ok(totalRounds === 600, 'played ' + totalRounds + ' full rounds without an invariant failure');
  console.log('  (observed ' + ties + ' ties, ' + kapothis + ' kapothis over ' + totalRounds + ' rounds)');
})();

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log('\n=====================================');
console.log('  Passed: ' + passed + '   Failed: ' + failed);
console.log('=====================================');
process.exit(failed === 0 ? 0 : 1);
