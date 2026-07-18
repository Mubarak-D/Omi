/*
 * All user-facing strings live here so translation (Sinhala/Tamil/English) is a
 * later drop-in, not a rewrite (Spec Section 13). Phase 1 ships English only.
 *
 * Usage: STRINGS.t('trumpAnnounce', { suit: 'Spades' })
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.STRINGS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LOCALES = {
    en: {
      appTitle: 'Omi',
      tagline: 'The classic 4-player trick game',

      // Menu
      newGame: 'New Game',
      howToPlay: 'How to Play',
      continueMatch: 'Continue Match',
      tokenTarget: 'Play to',
      tokens5: '5 tokens',
      tokens10: '10 tokens',
      startMatch: 'Start Match',
      cosmetics: 'Card Backs',

      // Seats
      you: 'You',
      partner: 'Partner',
      leftBot: 'West',
      rightBot: 'East',
      teamAName: 'Your Team',
      teamBName: 'Opponents',

      // Trump
      chooseTrumpTitle: 'Choose Trump',
      chooseTrumpHint: 'Pick the trump suit from your first 4 cards.',
      trumpAnnounce: '{suit} are trump',
      trumpLabel: 'Trump',
      hearts: 'Hearts',
      diamonds: 'Diamonds',
      clubs: 'Clubs',
      spades: 'Spades',

      // Play
      yourTurn: 'Your turn',
      waitingFor: 'Waiting for {who}',
      trickLabel: 'Trick',
      ofEight: 'of 8',
      trickWonBy: '{who} won trick {n}',
      leadsNext: '{who} leads',
      callKapothi: 'Call Kapothi',
      kapothiCalled: '{who} called Kapothi!',

      // Scoring
      roundOver: 'Round Over',
      tricksLine: '{teamA} {a} — {b} {teamB}',
      scoreKapothiDeclaring: 'Kapothi! {who} swept all 8 tricks (+3)',
      scoreKapothiNondeclaring: 'Kapothi! {who} swept all 8 tricks (+3)',
      scoreSweepUncalled: '{who} swept all 8 but did not call Kapothi (+1)',
      scoreDeclaringWin: '{who} made the trump (+1)',
      scoreNondeclaringWin: '{who} beat the declarer (+2)',
      scoreTie: '4-4 tie — no tokens. Bonus point next round.',
      bonusApplied: '+1 tie-bonus to {who}',
      nextRound: 'Next Round',

      // Match over
      matchOver: 'Match Over',
      teamWins: '{who} win!',
      finalScore: 'Final: {a} — {b}',
      playAgain: 'Play Again',
      mainMenu: 'Main Menu',
      tiebreakRound: 'Tied at the target — one more round decides it.',

      // Ads / rewards
      adTitle: 'Ad playing…',
      adCountdown: '{n}s',
      adClose: 'Close',
      adRewardHint: 'Watch to see a suggested card',
      adRewardUndo: 'Watch to undo your last card',
      adRewardUnlock: 'Watch to unlock this card back',
      hintButton: 'Hint',
      undoButton: 'Undo',
      hintShown: 'Suggested: play the highlighted card',
      undoDone: 'Your last card was returned',
      undoUnavailable: 'Nothing to undo right now',
      unlocked: 'Unlocked!',
      locked: 'Locked',
      unlockWatch: 'Watch ad to unlock',
      selected: 'Selected',
      select: 'Select',

      // Tutorial
      close: 'Close',
      back: 'Back'
    }
  };

  var current = 'en';

  function fmt(str, vars) {
    if (!vars) return str;
    return str.replace(/\{(\w+)\}/g, function (m, key) {
      return (vars[key] !== undefined) ? vars[key] : m;
    });
  }

  return {
    setLocale: function (loc) { if (LOCALES[loc]) current = loc; },
    getLocale: function () { return current; },
    t: function (key, vars) {
      var table = LOCALES[current] || LOCALES.en;
      var s = (table[key] !== undefined) ? table[key] : (LOCALES.en[key] !== undefined ? LOCALES.en[key] : key);
      return fmt(s, vars);
    },
    suitName: function (suit) {
      var table = LOCALES[current] || LOCALES.en;
      return table[suit] || suit;
    }
  };
});
