/*
 * Omi — Phase 1 UI controller & turn/flow loop (Spec Sections 9-13).
 *
 * Everything reads from ONE state object (Section 11). Every action mutates the
 * state then re-renders. The turn loop guarantees only one seat acts at a time
 * and guards against re-entrancy / double input (Section 12).
 *
 * Depends on globals: OmiEngine (engine.js), STRINGS (strings.js).
 */
(function () {
  'use strict';

  var E = window.OmiEngine;
  var S = window.STRINGS;

  var HUMAN = 0;
  var SAVE_KEY = 'omi_game_v1';
  var PROFILE_KEY = 'omi_profile_v1';
  // Timings. `dly` collapses all delays in fast mode (?fast=1), used only by
  // the automated browser test so a full match completes quickly.
  function dly(ms) { return Game.fast ? 1 : ms; }
  var BOT_DELAY = function () { return Game.fast ? 1 : (600 + Math.floor(Math.random() * 300)); }; // 600-900ms
  var POST_HUMAN_UNDO_MS = 1500; // window to tap Undo before the next player responds

  var SUIT_SYM = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };
  var RED_SUITS = { hearts: true, diamonds: true };

  var CARD_BACKS = [
    { id: 'classic', cls: '', locked: false },
    { id: 'ocean', cls: 'ocean', locked: true },
    { id: 'sunset', cls: 'sunset', locked: true },
    { id: 'forest', cls: 'forest', locked: true }
  ];

  // ===========================================================================
  // Profile (persists across matches): cosmetics + last chosen target.
  // ===========================================================================
  var profile = loadProfile();

  function loadProfile() {
    try {
      var p = JSON.parse(localStorage.getItem(PROFILE_KEY));
      if (p && p.unlockedCosmetics) return p;
    } catch (e) {}
    return { unlockedCosmetics: ['classic'], selectedCardBack: 'classic', tokenTarget: 5 };
  }
  function saveProfile() {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch (e) {}
  }

  // ===========================================================================
  // Controller
  // ===========================================================================
  var Game = {
    state: null,
    busy: false,        // re-entrancy guard: true while a bot/resolve is pending
    botTimer: null,
    undoTimer: null,
    hintCard: null,     // card object to highlight for the human this turn
    undoArmed: false,   // human just played; Undo reward is available
    fast: false,        // test-only: collapse delays (?fast=1)
    autoHuman: false,   // test-only: auto-play the human seat (?auto=1)

    // ---- lifecycle ----------------------------------------------------------

    init: function () {
      this.fast = /[?&]fast=1/.test(location.search) || /[?&]auto=1/.test(location.search);
      this.autoHuman = /[?&]auto=1/.test(location.search);
      this.bindMenu();
      this.bindGame();
      applyStaticStrings();
      // Restore an in-progress match if one exists.
      var saved = this.loadGame();
      if (saved && saved.phase && saved.phase !== 'menu' && saved.phase !== 'matchOver') {
        document.getElementById('btn-continue').classList.remove('hidden');
      }
    },

    freshState: function (tokenTarget) {
      return {
        phase: 'menu',
        settings: { tokenTarget: tokenTarget },
        dealerSeat: 0,
        declarerSeat: 0,
        trumpSuit: null,
        hands: { 0: [], 1: [], 2: [], 3: [] },
        pendingDeal: null,      // remaining 16 cards during choosingTrump
        currentTrick: [],
        ledSuit: null,
        leaderSeat: 0,
        turnSeat: 0,
        tricksWon: { teamA: 0, teamB: 0 },
        tokens: { teamA: 0, teamB: 0 },
        bonusPending: false,
        kapothiCalled: false,
        kapothiCallingTeam: null,
        trickNumber: 1,
        playedCards: [],
        roundResult: null,
        winner: null
      };
    },

    startMatch: function (tokenTarget) {
      this.clearTimers();
      this.state = this.freshState(tokenTarget);
      this.state.dealerSeat = 0; // round 1 dealer is a fixed seat
      showScreen('game');
      this.startRound();
    },

    startRound: function () {
      var st = this.state;
      this.clearTimers();
      this.busy = false;
      this.hintCard = null;
      this.undoArmed = false;

      var deck = E.shuffle(E.buildDeck(), Math.random);
      var first = E.dealFirstFour(deck);
      st.declarerSeat = E.declarerFor(st.dealerSeat);
      st.hands = first.hands;
      st.pendingDeal = first.rest;
      st.trumpSuit = null;
      st.currentTrick = [];
      st.ledSuit = null;
      st.tricksWon = { teamA: 0, teamB: 0 };
      st.kapothiCalled = false;
      st.kapothiCallingTeam = null;
      st.trickNumber = 1;
      st.playedCards = [];
      st.roundResult = null;
      st.phase = 'choosingTrump';
      st.leaderSeat = st.declarerSeat;
      st.turnSeat = st.declarerSeat;
      this.saveGame();

      this.render();
      this.beginTrumpChoice();
    },

    // ---- trump choice (Spec Section 4) --------------------------------------

    beginTrumpChoice: function () {
      var st = this.state;
      if (st.declarerSeat === HUMAN) {
        if (this.autoHuman) {
          var selfT = this;
          this.botTimer = setTimeout(function () {
            selfT.commitTrump(E.botChooseTrump(st.hands[HUMAN]));
          }, dly(20));
          return;
        }
        this.showTrumpModal(st.hands[HUMAN]);
      } else {
        // Bot declarer chooses from its first 4 cards, then announces.
        var self = this;
        this.busy = true;
        this.botTimer = setTimeout(function () {
          var trump = E.botChooseTrump(st.hands[st.declarerSeat]);
          self.commitTrump(trump);
        }, dly(700));
      }
    },

    commitTrump: function (suit) {
      var st = this.state;
      st.trumpSuit = suit;
      // Second deal — everyone ends with 8 (Spec Section 3/4).
      E.dealRemaining(st.hands, st.pendingDeal);
      st.pendingDeal = null;
      st.phase = 'playingTrick';
      st.leaderSeat = st.declarerSeat;
      st.turnSeat = st.declarerSeat;
      this.busy = false;
      this.saveGame();
      hide('trump-modal');
      this.toast(S.t('trumpAnnounce', { suit: S.suitName(suit) }));
      this.render();
      this.beginTrick();
    },

    // ---- trick loop (Spec Sections 5 & 12) ----------------------------------

    beginTrick: function () {
      var st = this.state;
      st.currentTrick = [];
      st.ledSuit = null;
      st.turnSeat = st.leaderSeat;
      // Bots on the declaring team may call Kapothi at the start of a trick.
      this.maybeBotKapothi();
      this.render();
      this.advanceTurn();
    },

    advanceTurn: function () {
      var st = this.state;
      if (st.phase !== 'playingTrick') return;
      if (st.turnSeat === HUMAN) {
        // Wait for input. No timer auto-plays the human in Phase 1.
        // Clear the guard BEFORE rendering so legal cards become clickable.
        this.busy = false;
        this.render();
        if (this.autoHuman) {
          var selfA = this;
          this.botTimer = setTimeout(function () {
            if (selfA.state.turnSeat === HUMAN && selfA.state.phase === 'playingTrick') {
              selfA.humanPlay(E.botChooseCard({
                hand: selfA.state.hands[HUMAN], trickSoFar: selfA.state.currentTrick,
                ledSuit: selfA.state.ledSuit, trumpSuit: selfA.state.trumpSuit, seat: HUMAN
              }));
            }
          }, dly(20));
        }
      } else {
        this.busy = true;
        this.render();
        var self = this;
        this.botTimer = setTimeout(function () { self.botPlay(st.turnSeat); }, BOT_DELAY());
      }
    },

    botPlay: function (seat) {
      var st = this.state;
      if (st.phase !== 'playingTrick' || st.turnSeat !== seat) return;
      var card = E.botChooseCard({
        hand: st.hands[seat], trickSoFar: st.currentTrick, ledSuit: st.ledSuit,
        trumpSuit: st.trumpSuit, seat: seat
      });
      this.playCard(seat, card);
    },

    // Human taps a card.
    humanPlay: function (card) {
      var st = this.state;
      if (this.busy) return;                       // ignore during bot/resolve
      if (st.phase !== 'playingTrick' || st.turnSeat !== HUMAN) return;
      if (!E.isLegalMove(st.hands[HUMAN], st.ledSuit, card)) return;
      this.hintCard = null;
      this.playCard(HUMAN, card);
    },

    playCard: function (seat, card) {
      var st = this.state;
      // Remove exactly one matching card from the hand.
      var hand = st.hands[seat];
      for (var i = 0; i < hand.length; i++) {
        if (E.sameCard(hand[i], card)) { hand.splice(i, 1); break; }
      }
      if (st.ledSuit === null) st.ledSuit = card.suit;
      st.currentTrick.push({ seat: seat, card: card });
      this.assertInvariants();
      this.saveGame();
      this.render();

      if (st.currentTrick.length === 4) {
        this.busy = true;
        this.undoArmed = false;
        var self = this;
        this.botTimer = setTimeout(function () { self.resolveTrick(); }, dly(750));
        return;
      }

      // Trick not complete — advance to the next seat clockwise.
      st.turnSeat = E.nextSeat(st.turnSeat);

      if (seat === HUMAN) {
        // Give the human a brief window to use the Undo reward before the next
        // player responds (Spec Section 9 — undo restricted to before the trick
        // moves on).
        this.undoArmed = true;
        this.busy = true;
        this.render();
        var self2 = this;
        this.undoTimer = setTimeout(function () {
          self2.undoArmed = false;
          self2.busy = false;
          self2.render();
          self2.advanceTurn();
        }, POST_HUMAN_UNDO_MS);
      } else {
        this.advanceTurn();
      }
    },

    // Resolve a completed 4-card trick. All state mutations happen atomically
    // in the timeout so that a refresh during the "show the finished trick"
    // pause restores cleanly (currentTrick stays length 4, tricksWon unchanged)
    // and resume() simply calls resolveTrick again. This also avoids the
    // currentTrick/playedCards double-count in the conservation invariant.
    resolveTrick: function () {
      var st = this.state;
      if (st.currentTrick.length !== 4) return;
      var winner = E.trickWinner(st.currentTrick, st.trumpSuit, st.ledSuit);
      this.toast(S.t('trickWonBy', { who: seatName(winner), n: st.trickNumber }));

      var self = this;
      this.busy = true;
      this.botTimer = setTimeout(function () {
        st.tricksWon[E.teamOf(winner)]++;
        st.currentTrick.forEach(function (e) { st.playedCards.push(e.card); });
        st.currentTrick = [];
        st.ledSuit = null;
        st.leaderSeat = winner;
        st.turnSeat = winner;
        self.assertInvariants();
        if (st.trickNumber === 8) {
          self.scoreRound();
        } else {
          st.trickNumber++;
          self.saveGame();
          self.beginTrick();
        }
      }, dly(950));
    },

    // ---- Kapothi (Spec Section 6 soft rule) ---------------------------------

    maybeBotKapothi: function () {
      var st = this.state;
      if (st.kapothiCalled || st.trickNumber > 5) return;
      var declaringTeam = E.teamOf(st.declarerSeat);
      for (var k = 0; k < 4; k++) {
        var seat = (st.leaderSeat + k) % 4;
        if (seat === HUMAN) continue; // human decides via the button
        if (E.botShouldCallKapothi({
          hand: st.hands[seat], trumpSuit: st.trumpSuit, trickNumber: st.trickNumber,
          declaringTeam: declaringTeam, botSeat: seat, tricksWon: st.tricksWon,
          playedCards: st.playedCards
        })) {
          st.kapothiCalled = true;
          st.kapothiCallingTeam = declaringTeam;
          this.toast(S.t('kapothiCalled', { who: seatName(seat) }));
          break;
        }
      }
    },

    humanCallKapothi: function () {
      var st = this.state;
      if (st.kapothiCalled) return;
      if (E.teamOf(HUMAN) !== E.teamOf(st.declarerSeat)) return;
      if (st.trickNumber > 5) return;
      st.kapothiCalled = true;
      st.kapothiCallingTeam = E.teamOf(HUMAN);
      this.toast(S.t('kapothiCalled', { who: S.t('you') }));
      this.saveGame();
      this.render();
    },

    // ---- scoring & match end (Spec Sections 6 & 7) --------------------------

    scoreRound: function () {
      var st = this.state;
      st.phase = 'roundScoring';
      if (st.tricksWon.teamA + st.tricksWon.teamB !== 8) {
        throw new Error('tricksWon must total 8');
      }
      var declaringTeam = E.teamOf(st.declarerSeat);
      var res = E.scoreRound(st.tricksWon, declaringTeam, st.kapothiCalled, st.kapothiCallingTeam, st.bonusPending);
      var bonusBefore = st.bonusPending;

      st.tokens.teamA += res.award.teamA;
      st.tokens.teamB += res.award.teamB;
      st.bonusPending = res.newBonusPending;

      var target = st.settings.tokenTarget;
      var aHit = st.tokens.teamA >= target;
      var bHit = st.tokens.teamB >= target;
      var matchWinner = null;
      if (aHit || bHit) {
        if (st.tokens.teamA !== st.tokens.teamB) {
          matchWinner = st.tokens.teamA > st.tokens.teamB ? 'teamA' : 'teamB';
        }
        // else exactly equal at/above target -> tiebreaker round (no winner yet)
      }

      // Persist the computed result so a refresh on the results overlay can
      // re-display it WITHOUT recomputing (which would double-apply tokens).
      st.roundResult = {
        resultType: res.resultType,
        award: res.award,
        declaringTeam: declaringTeam,
        bonusBefore: bonusBefore,
        matchWinner: matchWinner,
        tricksSnapshot: { teamA: st.tricksWon.teamA, teamB: st.tricksWon.teamB }
      };
      this.saveGame();
      this.showRoundResult();
    },

    nextRound: function () {
      hide('overlay');
      this.state.dealerSeat = E.nextSeat(this.state.dealerSeat);
      this.startRound();
    },

    endMatch: function (winner) {
      var st = this.state;
      st.phase = 'matchOver';
      st.winner = winner;
      this.saveGame();
      this.showMatchOver(winner);
    },

    // ---- rewarded-ad hook (Spec Section 9) ----------------------------------
    //
    // The ONE place ad logic lives. Swap this body for a real SDK in Phase 2;
    // nothing else in the app changes.
    playRewardedAd: function (onComplete, onSkip) {
      var modal = document.getElementById('ad-modal');
      var countEl = document.getElementById('ad-countdown');
      var fill = document.getElementById('ad-bar-fill');
      var closeBtn = document.getElementById('btn-ad-close');
      var total = 3.0, remaining = total, done = false;
      show('ad-modal');
      countEl.textContent = S.t('adCountdown', { n: Math.ceil(remaining) });
      fill.style.width = '0%';

      var tick = setInterval(function () {
        remaining -= 0.1;
        if (remaining < 0) remaining = 0;
        countEl.textContent = S.t('adCountdown', { n: Math.ceil(remaining) });
        fill.style.width = ((total - remaining) / total * 100) + '%';
        if (remaining <= 0 && !done) {
          done = true;
          cleanup();
          if (onComplete) onComplete();
        }
      }, 100);

      function cleanup() {
        clearInterval(tick);
        hide('ad-modal');
        closeBtn.onclick = null;
      }
      // Early close -> reward NOT granted.
      closeBtn.onclick = function () {
        if (done) return;
        done = true;
        cleanup();
        if (onSkip) onSkip();
      };
    },

    useHint: function () {
      var st = this.state;
      if (st.phase !== 'playingTrick' || st.turnSeat !== HUMAN || this.busy) return;
      var self = this;
      this.playRewardedAd(function () {
        var card = E.botChooseCard({
          hand: st.hands[HUMAN], trickSoFar: st.currentTrick, ledSuit: st.ledSuit,
          trumpSuit: st.trumpSuit, seat: HUMAN
        });
        self.hintCard = card;
        self.toast(S.t('hintShown'));
        self.render();
      }, function () {});
    },

    useUndo: function () {
      var st = this.state;
      var self = this;
      if (!this.canUndo()) { this.toast(S.t('undoUnavailable')); return; }
      // Freeze the auto-advance while the ad plays.
      clearTimeout(this.undoTimer);
      this.playRewardedAd(function () {
        if (!self.canUndo()) { self.toast(S.t('undoUnavailable')); self.resumeAfterUndoWindow(); return; }
        var last = st.currentTrick.pop();
        st.hands[HUMAN].push(last.card);
        if (st.currentTrick.length === 0) st.ledSuit = null;
        st.turnSeat = HUMAN;
        self.undoArmed = false;
        self.busy = false;
        self.saveGame();
        self.toast(S.t('undoDone'));
        self.render();
      }, function () {
        // Skipped: resume normal flow from where we paused.
        self.resumeAfterUndoWindow();
      });
    },

    // The human's last card is still the most recent in an incomplete trick.
    canUndo: function () {
      var st = this.state;
      if (!this.undoArmed) return false;
      if (st.phase !== 'playingTrick') return false;
      var t = st.currentTrick;
      return t.length > 0 && t.length < 4 && t[t.length - 1].seat === HUMAN;
    },

    resumeAfterUndoWindow: function () {
      this.undoArmed = false;
      this.busy = false;
      this.render();
      this.advanceTurn();
    },

    // ---- persistence (Spec Section 8/9/13) ----------------------------------

    saveGame: function () {
      try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.state)); } catch (e) {}
    },
    loadGame: function () {
      try { return JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { return null; }
    },
    clearSave: function () {
      try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    },

    resume: function () {
      var saved = this.loadGame();
      if (!saved) return false;
      this.state = saved;
      // Backfill any fields a very old save might lack.
      if (!this.state.playedCards) this.state.playedCards = [];
      this.clearTimers();
      this.busy = false;
      this.hintCard = null;
      this.undoArmed = false;
      showScreen('game');
      this.render();

      if (this.state.phase === 'choosingTrump') {
        this.beginTrumpChoice();
      } else if (this.state.phase === 'playingTrick') {
        // If a full trick was pending resolution when we saved, finish it;
        // otherwise resume the loop from whoever's turn it is.
        if (this.state.currentTrick.length === 4) this.resolveTrick();
        else this.advanceTurn();
      } else if (this.state.phase === 'roundScoring') {
        // Re-show the stored round result (no recompute -> no double tokens).
        if (this.state.roundResult) this.showRoundResult();
      } else if (this.state.phase === 'matchOver') {
        if (this.state.winner) this.showMatchOver(this.state.winner);
      }
      return true;
    },

    clearTimers: function () {
      clearTimeout(this.botTimer); this.botTimer = null;
      clearTimeout(this.undoTimer); this.undoTimer = null;
    },

    // ---- invariants (Spec Section 11) ---------------------------------------

    assertInvariants: function () {
      var st = this.state;
      var seen = {};
      var total = 0;
      var bad = false;
      function add(c) { if (seen[E.cardId(c)]) bad = true; seen[E.cardId(c)] = true; total++; }
      for (var s = 0; s < 4; s++) st.hands[s].forEach(add);
      st.currentTrick.forEach(function (e) { add(e.card); });
      total += st.playedCards.length;
      if (bad) console.error('INVARIANT: duplicate card detected');
      if (total !== 32) console.error('INVARIANT: card count is ' + total + ', expected 32');
      var completed = st.playedCards.length / 4;
      if (st.tricksWon.teamA + st.tricksWon.teamB !== completed) {
        console.error('INVARIANT: tricksWon sum != completed tricks');
      }
    },

    // =========================================================================
    // Rendering — every render reads purely from state.
    // =========================================================================

    render: function () {
      var st = this.state;
      if (!st) return;

      // topbar
      setText('trump-val', st.trumpSuit ? SUIT_SYM[st.trumpSuit] : '—');
      var trumpValEl = document.getElementById('trump-val');
      trumpValEl.style.color = st.trumpSuit && RED_SUITS[st.trumpSuit] ? 'var(--card-red)' : '#fff';
      setText('trick-val', st.trickNumber + '/8');
      setText('scoreA', st.tokens.teamA);
      setText('scoreB', st.tokens.teamB);

      // opponents (face-down counts + turn indicator)
      [1, 2, 3].forEach(function (seat) {
        var el = document.getElementById('seat-' + seat);
        el.querySelector('.seat-name').textContent = seatName(seat);
        var handEl = el.querySelector('.seat-hand');
        handEl.innerHTML = '';
        var n = st.hands[seat].length;
        for (var i = 0; i < n; i++) handEl.appendChild(cardBackEl());
        el.classList.toggle('active-turn', st.phase === 'playingTrick' && st.turnSeat === seat);
      });

      // trick area
      var slots = document.querySelectorAll('.trick-slot');
      slots.forEach(function (slot) { slot.innerHTML = ''; });
      st.currentTrick.forEach(function (entry) {
        var slot = document.querySelector('.trick-slot[data-seat="' + entry.seat + '"]');
        if (slot) slot.appendChild(cardFaceEl(entry.card));
      });

      // turn banner
      var banner = document.getElementById('turn-banner');
      if (st.phase === 'playingTrick') {
        banner.textContent = st.turnSeat === HUMAN ? S.t('yourTurn') : S.t('waitingFor', { who: seatName(st.turnSeat) });
      } else {
        banner.textContent = '';
      }

      // human hand
      this.renderHumanHand();
      this.renderHumanActions();
    },

    renderHumanHand: function () {
      var st = this.state;
      var handEl = document.getElementById('human-hand');
      handEl.innerHTML = '';
      document.getElementById('human-name').textContent = S.t('you');

      var canAct = st.phase === 'playingTrick' && st.turnSeat === HUMAN && !this.busy;
      var legal = canAct ? E.getLegalMoves(st.hands[HUMAN], st.ledSuit) : [];
      var legalIds = {};
      legal.forEach(function (c) { legalIds[E.cardId(c)] = true; });

      var self = this;
      // Sort the hand for readability: by suit then rank.
      var sorted = st.hands[HUMAN].slice().sort(function (a, b) {
        if (a.suit !== b.suit) return E.SUITS.indexOf(a.suit) - E.SUITS.indexOf(b.suit);
        return E.RANK_VALUE[a.rank] - E.RANK_VALUE[b.rank];
      });
      sorted.forEach(function (card) {
        var el = cardFaceEl(card);
        var isLegal = !!legalIds[E.cardId(card)];
        if (canAct) {
          el.classList.add(isLegal ? 'legal' : 'illegal');
          if (isLegal) {
            el.addEventListener('click', function () { self.humanPlay(card); });
          }
        }
        if (self.hintCard && E.sameCard(self.hintCard, card)) el.classList.add('hint');
        handEl.appendChild(el);
      });
    },

    renderHumanActions: function () {
      var st = this.state;
      var playing = st.phase === 'playingTrick';
      var myTurn = playing && st.turnSeat === HUMAN && !this.busy;

      var hintBtn = document.getElementById('btn-hint');
      hintBtn.disabled = !myTurn;

      var undoBtn = document.getElementById('btn-undo');
      undoBtn.disabled = !this.canUndo();

      // Kapothi button: human on declaring team, on/before trick 5, not yet called.
      var kBtn = document.getElementById('btn-kapothi');
      var eligible = playing && !st.kapothiCalled && st.trickNumber <= 5 &&
        E.teamOf(HUMAN) === E.teamOf(st.declarerSeat);
      kBtn.classList.toggle('hidden', !eligible);
    },

    // ---- modals / overlays --------------------------------------------------

    showTrumpModal: function (fourCards) {
      var preview = document.getElementById('trump-preview');
      preview.innerHTML = '';
      var sorted = fourCards.slice().sort(function (a, b) {
        if (a.suit !== b.suit) return E.SUITS.indexOf(a.suit) - E.SUITS.indexOf(b.suit);
        return E.RANK_VALUE[a.rank] - E.RANK_VALUE[b.rank];
      });
      sorted.forEach(function (c) { preview.appendChild(cardFaceEl(c)); });

      var wrap = document.getElementById('trump-buttons');
      wrap.innerHTML = '';
      var self = this;
      E.SUITS.forEach(function (suit) {
        var b = document.createElement('button');
        b.className = 'suit-btn ' + (RED_SUITS[suit] ? 'red' : 'black');
        b.innerHTML = '<span>' + SUIT_SYM[suit] + '</span><span class="lbl">' + S.suitName(suit) + '</span>';
        b.addEventListener('click', function () { self.commitTrump(suit); });
        wrap.appendChild(b);
      });
      show('trump-modal');
    },

    // Reads purely from the persisted st.roundResult so it is safe to call on
    // a fresh page load after a refresh.
    showRoundResult: function () {
      var st = this.state;
      var rr = st.roundResult;
      var card = document.getElementById('overlay-card');
      var msgKey = {
        kapothi_declaring: 'scoreKapothiDeclaring',
        kapothi_nondeclaring: 'scoreKapothiNondeclaring',
        sweep_uncalled: 'scoreSweepUncalled',
        declaring_win: 'scoreDeclaringWin',
        nondeclaring_win: 'scoreNondeclaringWin',
        tie: 'scoreTie'
      }[rr.resultType];

      var tricks = rr.tricksSnapshot;
      var winnerTeamForMsg;
      if (rr.resultType === 'tie') winnerTeamForMsg = null;
      else if (rr.award.teamA > 0 && rr.award.teamB === 0) winnerTeamForMsg = 'teamA';
      else if (rr.award.teamB > 0 && rr.award.teamA === 0) winnerTeamForMsg = 'teamB';
      else winnerTeamForMsg = rr.declaringTeam;

      var whoLabel = winnerTeamForMsg ? teamLabel(winnerTeamForMsg) : '';
      var bonusHtml = '';
      if (rr.bonusBefore) {
        var bt = tricks.teamA > 4 ? 'teamA' : (tricks.teamB > 4 ? 'teamB' : null);
        if (bt) bonusHtml = '<div class="result-bonus">' + S.t('bonusApplied', { who: teamLabel(bt) }) + '</div>';
      }

      card.innerHTML =
        '<h2>' + S.t('roundOver') + '</h2>' +
        '<div class="result-tricks">' + teamLabel('teamA') + ' ' + tricks.teamA +
          ' — ' + tricks.teamB + ' ' + teamLabel('teamB') + '</div>' +
        '<div class="result-line">' + S.t(msgKey, { who: whoLabel }) + '</div>' +
        bonusHtml +
        '<div class="muted">' + teamLabel('teamA') + ': ' + st.tokens.teamA + ' · ' +
          teamLabel('teamB') + ': ' + st.tokens.teamB + '</div>';

      var self = this;
      var target = st.settings.tokenTarget;
      var matchWinner = rr.matchWinner;

      // If both teams reached the target but are exactly equal, play a
      // tiebreaker round (Spec Section 7) — no winner yet.
      if (!matchWinner && (st.tokens.teamA >= target || st.tokens.teamB >= target) &&
          st.tokens.teamA === st.tokens.teamB) {
        var tb = document.createElement('div');
        tb.className = 'result-bonus';
        tb.textContent = S.t('tiebreakRound');
        card.appendChild(tb);
      }

      var btn = document.createElement('button');
      btn.className = 'btn btn-primary';
      if (matchWinner) {
        btn.textContent = S.t('mainMenu');
        btn.onclick = function () { hide('overlay'); self.endMatch(matchWinner); };
      } else {
        btn.textContent = S.t('nextRound');
        btn.onclick = function () { self.nextRound(); };
      }
      card.appendChild(btn);
      show('overlay');
      if (this.autoHuman) setTimeout(function () { btn.onclick(); }, dly(20));
    },

    showMatchOver: function (winner) {
      var st = this.state;
      var card = document.getElementById('overlay-card');
      var cls = winner === 'teamA' ? 'win-team-A' : 'win-team-B';
      card.innerHTML =
        '<h2 class="' + cls + '">' + S.t('matchOver') + '</h2>' +
        '<div class="result-tricks ' + cls + '">' + S.t('teamWins', { who: teamLabel(winner) }) + '</div>' +
        '<div class="result-line">' + S.t('finalScore', { a: st.tokens.teamA, b: st.tokens.teamB }) + '</div>';

      var self = this;
      var again = document.createElement('button');
      again.className = 'btn btn-primary';
      again.textContent = S.t('playAgain');
      again.onclick = function () { hide('overlay'); self.startMatch(st.settings.tokenTarget); };

      var menu = document.createElement('button');
      menu.className = 'btn btn-ghost';
      menu.textContent = S.t('mainMenu');
      menu.onclick = function () { hide('overlay'); self.clearSave(); showScreen('menu'); document.getElementById('btn-continue').classList.add('hidden'); };

      card.appendChild(again);
      card.appendChild(menu);
      show('overlay');
    },

    // ---- toast --------------------------------------------------------------

    toast: function (msg) {
      var el = document.getElementById('toast');
      el.textContent = msg;
      el.classList.remove('hidden');
      clearTimeout(this._toastTimer);
      // Re-trigger the CSS animation.
      el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
      this._toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 1600);
    },

    // ---- event binding ------------------------------------------------------

    bindMenu: function () {
      var self = this;
      document.getElementById('btn-newgame').addEventListener('click', function () {
        self.startMatch(profile.tokenTarget);
      });
      document.getElementById('btn-continue').addEventListener('click', function () {
        self.resume();
      });
      document.getElementById('btn-howto').addEventListener('click', function () {
        renderHowTo();
        showScreen('howto');
      });
      document.getElementById('btn-howto-back').addEventListener('click', function () {
        showScreen('menu');
      });
      document.getElementById('btn-cosmetics').addEventListener('click', function () {
        self.showCosmetics();
      });
      document.getElementById('btn-cos-close').addEventListener('click', function () {
        hide('cosmetics-modal');
      });
      // token target segmented control
      document.querySelectorAll('#target-seg .seg-btn').forEach(function (b) {
        if (parseInt(b.getAttribute('data-target'), 10) === profile.tokenTarget) {
          document.querySelectorAll('#target-seg .seg-btn').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
        }
        b.addEventListener('click', function () {
          document.querySelectorAll('#target-seg .seg-btn').forEach(function (x) { x.classList.remove('active'); });
          b.classList.add('active');
          profile.tokenTarget = parseInt(b.getAttribute('data-target'), 10);
          saveProfile();
        });
      });
    },

    bindGame: function () {
      var self = this;
      document.getElementById('btn-hint').addEventListener('click', function () { self.useHint(); });
      document.getElementById('btn-undo').addEventListener('click', function () { self.useUndo(); });
      document.getElementById('btn-kapothi').addEventListener('click', function () { self.humanCallKapothi(); });
      document.getElementById('btn-menu').addEventListener('click', function () {
        // Leave to menu; the match stays saved so Continue works.
        self.clearTimers();
        showScreen('menu');
        document.getElementById('btn-continue').classList.remove('hidden');
      });
    },

    showCosmetics: function () {
      var grid = document.getElementById('cosmetics-grid');
      grid.innerHTML = '';
      var self = this;
      CARD_BACKS.forEach(function (cb) {
        var owned = profile.unlockedCosmetics.indexOf(cb.id) >= 0;
        var selected = profile.selectedCardBack === cb.id;
        var item = document.createElement('div');
        item.className = 'cos-item' + (selected ? ' selected' : '');

        var back = document.createElement('div');
        back.className = 'cardback ' + cb.cls;
        item.appendChild(back);

        var btn = document.createElement('button');
        btn.className = 'cos-btn' + (owned ? ' owned' : '');
        if (owned) {
          btn.textContent = selected ? S.t('selected') : S.t('select');
          btn.onclick = function () {
            profile.selectedCardBack = cb.id;
            saveProfile();
            self.showCosmetics();
            self.render();
          };
        } else {
          btn.textContent = S.t('unlockWatch');
          btn.onclick = function () {
            self.playRewardedAd(function () {
              if (profile.unlockedCosmetics.indexOf(cb.id) < 0) profile.unlockedCosmetics.push(cb.id);
              profile.selectedCardBack = cb.id;
              saveProfile();
              self.toast(S.t('unlocked'));
              self.showCosmetics();
              self.render();
            }, function () {});
          };
        }
        item.appendChild(btn);
        grid.appendChild(item);
      });
      show('cosmetics-modal');
    }
  };

  // ===========================================================================
  // Small DOM helpers
  // ===========================================================================

  function cardFaceEl(card) {
    var el = document.createElement('div');
    el.className = 'card' + (RED_SUITS[card.suit] ? ' red' : '');
    var sym = SUIT_SYM[card.suit];
    el.innerHTML =
      '<span class="corner tl">' + card.rank + sym + '</span>' +
      '<span class="rank">' + card.rank + '</span>' +
      '<span class="suit">' + sym + '</span>' +
      '<span class="corner br">' + card.rank + sym + '</span>';
    return el;
  }

  function cardBackEl() {
    var el = document.createElement('div');
    var cls = (CARD_BACKS.filter(function (c) { return c.id === profile.selectedCardBack; })[0] || CARD_BACKS[0]).cls;
    el.className = 'cardback ' + cls;
    return el;
  }

  function seatName(seat) {
    if (seat === 0) return S.t('you');
    if (seat === 2) return S.t('partner');
    if (seat === 1) return S.t('leftBot');
    return S.t('rightBot');
  }

  function teamLabel(team) {
    return team === 'teamA' ? S.t('teamAName') : S.t('teamBName');
  }

  function setText(id, val) { document.getElementById(id).textContent = val; }
  function show(id) { document.getElementById(id).classList.remove('hidden'); }
  function hide(id) { document.getElementById(id).classList.add('hidden'); }

  function showScreen(name) {
    document.querySelectorAll('.screen').forEach(function (s) { s.classList.remove('active'); });
    document.getElementById('screen-' + name).classList.add('active');
  }

  // Fill any element with data-str="key" from the strings table.
  function applyStaticStrings() {
    document.querySelectorAll('[data-str]').forEach(function (el) {
      el.textContent = S.t(el.getAttribute('data-str'));
    });
  }

  function renderHowTo() {
    var body = document.getElementById('howto-body');
    body.innerHTML =
      '<h1>' + S.t('howToPlay') + '</h1>' +
      '<p>Omi is a 4-player trick game. You (bottom) partner with the player across from you (top) against the two side players.</p>' +
      '<h3>The cards</h3>' +
      '<p>32 cards, 8 per suit. Strength, high to low: <b>A K Q J 10 9 8 7</b>.</p>' +
      '<h3>Trump</h3>' +
      '<p>Each round one player (the declarer) sees only their first 4 cards and picks a <b>trump</b> suit. Trump beats every other suit.</p>' +
      '<h3>Follow suit</h3>' +
      '<p>Each trick, you must play the suit that was led if you hold it. If you cannot follow, you may play a trump (to win) or throw any card. Illegal cards are dimmed for you automatically.</p>' +
      '<h3>Winning a trick</h3>' +
      '<p>Highest trump wins. If no trump was played, the highest card of the <b>led suit</b> wins. A high card of another suit cannot win — it is just a discard.</p>' +
      '<h3>Scoring a round</h3>' +
      '<ul>' +
      '<li>Declaring team wins 5–7 tricks: <b>1 token</b>.</li>' +
      '<li>Other team wins 5–7 tricks: <b>2 tokens</b> (they beat the declarer on their own trump).</li>' +
      '<li>All 8 tricks (Kapothi): <b>3 tokens</b> — but the declaring team must tap <b>Call Kapothi</b> by trick 5, or a sweep is worth only 1.</li>' +
      '<li>4–4 tie: no tokens, but +1 bonus goes to next round&rsquo;s winner.</li>' +
      '</ul>' +
      '<p>Tokens never go down. First team to your chosen target (5 or 10) wins.</p>' +
      '<h3>Rewards</h3>' +
      '<p><b>Hint</b> highlights a suggested card. <b>Undo</b> takes back your last card (only before the next player responds). You can also unlock card backs. Each is optional and shows a short stub ad.</p>';
  }

  // ===========================================================================
  // Boot
  // ===========================================================================
  document.addEventListener('DOMContentLoaded', function () {
    Game.init();
    window.OmiGame = Game; // expose for debugging / manual testing
  });
})();
