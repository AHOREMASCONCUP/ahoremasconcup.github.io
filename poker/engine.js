/* Poker Night — chip and betting engine. No cards: the deck is dealt by hand at the table.
   Every function takes the table state, changes it in place and returns an error string or null. */
(function (root) {
  'use strict';

  var STREETS = ['Pre-flop', 'Flop', 'Turn', 'River'];
  var DEFAULT_NAMES = ['Jainam', 'Akshay', 'Pakshal', 'Ankit', 'Sayyam', 'Aman'];
  var MAX_PLAYERS = 9;

  function uid() { return Math.random().toString(36).slice(2, 8); }

  function newPlayer(name, buyin) {
    return { id: uid(), name: String(name).slice(0, 14), stack: buyin, bought: buyin,
      inHand: false, folded: false, allin: false, bet: 0, total: 0, acted: false, last: '' };
  }

  function newTable(names, buyin) {
    buyin = buyin || 500;
    return {
      v: 0, stamp: '', players: (names || DEFAULT_NAMES).map(function (n) { return newPlayer(n, buyin); }),
      phase: 'idle', street: 0, dealer: null, turn: null, cur: 0, minRaise: 10,
      sb: 5, bb: 10, buyin: buyin, pots: [], hand: 0, log: [], note: ''
    };
  }

  function P(S, id) { for (var i = 0; i < S.players.length; i++) if (S.players[i].id === id) return S.players[i]; return null; }
  function idx(S, id) { for (var i = 0; i < S.players.length; i++) if (S.players[i].id === id) return i; return -1; }
  function say(S, t) { S.log.push(t); if (S.log.length > 40) S.log.shift(); }
  function live(S) { return S.players.filter(function (p) { return p.inHand && !p.folded; }); }
  function active(S) { return S.players.filter(function (p) { return p.inHand && !p.folded && !p.allin; }); }
  function potTotal(S) {
    if (S.phase === 'show') return S.pots.reduce(function (a, q) { return a + q.amt; }, 0);
    return S.players.reduce(function (a, p) { return a + (p.inHand ? p.total : 0); }, 0);
  }

  /* next player after `fromId` (seat order, wrapping) that passes `test` */
  function nextAfter(S, fromId, test) {
    var n = S.players.length, start = idx(S, fromId);
    for (var k = 1; k <= n; k++) { var p = S.players[(start + k) % n]; if (test(p)) return p; }
    return null;
  }

  function pay(p, amt) {
    amt = Math.min(amt, p.stack);
    p.stack -= amt; p.bet += amt; p.total += amt;
    if (p.stack === 0) p.allin = true;
    return amt;
  }

  function startHand(S) {
    if (S.phase !== 'idle') return 'Finish this hand first';
    var elig = S.players.filter(function (p) { return p.stack > 0; });
    if (elig.length < 2) return 'Need at least 2 players with chips';
    S.players.forEach(function (p) {
      p.inHand = p.stack > 0; p.folded = false; p.allin = false; p.bet = 0; p.total = 0; p.acted = false; p.last = '';
    });
    var inH = function (p) { return p.inHand; };
    var d = (S.dealer && idx(S, S.dealer) >= 0) ? nextAfter(S, S.dealer, inH) : elig[0];
    S.dealer = d.id;
    var sb = elig.length === 2 ? d : nextAfter(S, d.id, inH);
    var bb = nextAfter(S, sb.id, inH);
    S.hand += 1; S.street = 0; S.phase = 'bet'; S.pots = []; S.note = '';
    pay(sb, S.sb); sb.last = 'SB ' + sb.bet;
    pay(bb, S.bb); bb.last = 'BB ' + bb.bet;
    S.cur = S.bb; S.minRaise = S.bb;
    say(S, 'Hand ' + S.hand + ' · dealer ' + d.name + ' · blinds ' + sb.name + ' / ' + bb.name);
    advance(S, bb.id);
    return null;
  }

  function toCall(S, p) { return Math.max(0, Math.min(S.cur - p.bet, p.stack)); }
  /* smallest and largest legal "raise to" totals for the player to act */
  function raiseRange(S, p) {
    var max = p.bet + p.stack, min = Math.min(S.cur + S.minRaise, max);
    return { min: min, max: max, can: max > S.cur };
  }

  function act(S, id, type, amount) {
    if (S.phase !== 'bet') return 'No betting right now';
    if (S.turn !== id) return 'Not your turn';
    var p = P(S, id);
    if (type === 'fold') { p.folded = true; p.last = 'Fold'; say(S, p.name + ' folds'); }
    else if (type === 'call') {
      var need = S.cur - p.bet;
      if (need <= 0) { p.last = 'Check'; say(S, p.name + ' checks'); }
      else { var paid = pay(p, need); p.last = p.allin ? 'All-in ' + p.bet : 'Call ' + paid; say(S, p.name + (p.allin ? ' is all-in for ' + p.bet : ' calls ' + paid)); }
    } else if (type === 'raise') {
      amount = Math.floor(Number(amount));
      var r = raiseRange(S, p);
      if (!r.can) return 'Not enough chips to raise';
      if (!(amount >= r.min && amount <= r.max)) return 'Raise must be between ' + r.min + ' and ' + r.max;
      var by = amount - S.cur, wasBet = S.cur === 0;
      pay(p, amount - p.bet);
      if (by >= S.minRaise) S.minRaise = by;
      S.cur = amount;
      S.players.forEach(function (q) { if (q.id !== id) q.acted = false; });
      p.last = p.allin ? 'All-in ' + amount : (wasBet ? 'Bet ' : 'Raise ') + amount;
      say(S, p.name + (p.allin ? ' goes all-in, ' : (wasBet ? ' bets ' : ' raises to ')) + amount);
    } else return 'Unknown action';
    p.acted = true;
    advance(S, id);
    return null;
  }

  function advance(S, fromId) {
    var lv = live(S);
    if (lv.length === 1) {                       /* everyone else folded */
      var w = lv[0], amt = potTotal(S);
      w.stack += amt; S.note = w.name + ' wins ' + amt; say(S, S.note);
      return endHand(S);
    }
    var ac = active(S);
    var done = ac.every(function (a) { return a.bet === S.cur && (a.acted || ac.length === 1); });
    if (!done) {
      S.turn = nextAfter(S, fromId, function (p) { return p.inHand && !p.folded && !p.allin && (!p.acted || p.bet < S.cur); }).id;
      return;
    }
    if (S.street === 3 || ac.length <= 1) return showdown(S);
    S.street += 1; S.cur = 0; S.minRaise = S.bb;
    S.players.forEach(function (p) { p.bet = 0; p.acted = false; if (p.inHand && !p.folded && !p.allin) p.last = ''; });
    say(S, '— ' + STREETS[S.street] + ' — pot ' + potTotal(S));
    S.turn = nextAfter(S, S.dealer, function (p) { return p.inHand && !p.folded && !p.allin; }).id;
  }

  function showdown(S) {
    var inH = S.players.filter(function (p) { return p.inHand; });
    var lv = live(S), levels = [];
    lv.forEach(function (p) { if (levels.indexOf(p.total) < 0) levels.push(p.total); });
    levels.sort(function (a, b) { return a - b; });
    var pots = [], prev = 0, all = potTotal(S), used = 0;
    levels.forEach(function (L) {
      var amt = 0;
      inH.forEach(function (p) { amt += Math.min(p.total, L) - Math.min(p.total, prev); });
      var elig = lv.filter(function (p) { return p.total >= L; }).map(function (p) { return p.id; });
      if (amt > 0) { pots.push({ amt: amt, elig: elig }); used += amt; }
      prev = L;
    });
    if (all > used && pots.length) pots[pots.length - 1].amt += all - used;
    S.players.forEach(function (p) { p.bet = 0; });
    S.pots = pots; S.phase = 'show'; S.turn = null; S.cur = 0;
    say(S, '— Showdown — pot ' + all);
    settleSolo(S);
  }

  /* a pot only one player can win (an uncalled extra bet) goes straight back to them */
  function settleSolo(S) {
    while (S.pots.length && S.pots[S.pots.length - 1].elig.length === 1) {
      var q = S.pots.pop(), p = P(S, q.elig[0]);
      p.stack += q.amt; say(S, q.amt + ' returned to ' + p.name);
    }
    if (!S.pots.length) endHand(S);
  }

  /* award the first open pot (main pot first) to one or more winners */
  function award(S, winners) {
    if (S.phase !== 'show' || !S.pots.length) return 'No pot to award';
    var q = S.pots[0];
    winners = (winners || []).filter(function (id) { return q.elig.indexOf(id) >= 0; });
    if (!winners.length) return 'Pick who won this pot';
    var order = [], n = S.players.length, d = Math.max(0, idx(S, S.dealer));
    for (var k = 1; k <= n; k++) { var pl = S.players[(d + k) % n]; if (winners.indexOf(pl.id) >= 0) order.push(pl); }
    var share = Math.floor(q.amt / order.length), rem = q.amt - share * order.length;
    order.forEach(function (p, i) { p.stack += share + (i < rem ? 1 : 0); });
    var names = order.map(function (p) { return p.name; }).join(' & ');
    S.note = names + (order.length > 1 ? ' split ' : ' wins ') + q.amt;
    say(S, S.note);
    S.pots.shift();
    if (!S.pots.length) endHand(S);
    return null;
  }

  function endHand(S) {
    S.phase = 'idle'; S.turn = null; S.cur = 0; S.pots = []; S.street = 0;
    S.players.forEach(function (p) { p.inHand = false; p.folded = false; p.allin = false; p.bet = 0; p.total = 0; p.acted = false; p.last = ''; });
  }

  function addPlayer(S, name, buyin) {
    name = String(name || '').trim();
    if (!name) return 'Type a name';
    if (S.players.length >= MAX_PLAYERS) return 'Table is full (' + MAX_PLAYERS + ')';
    if (S.players.some(function (p) { return p.name.toLowerCase() === name.toLowerCase(); })) return name + ' is already at the table';
    buyin = Math.floor(Number(buyin)); if (!(buyin > 0)) return 'Buy-in must be more than 0';
    S.players.push(newPlayer(name, buyin));
    say(S, name + ' joins with ' + buyin);
    return null;
  }

  function removePlayer(S, id) {
    var p = P(S, id); if (!p) return 'Player not found';
    if (S.phase !== 'idle') return 'Remove players between hands';
    if (S.dealer === id) {                 /* hand the button back one seat so the next deal moves on normally */
      var n = S.players.length;
      S.dealer = n > 1 ? S.players[(idx(S, id) - 1 + n) % n].id : null;
    }
    S.players.splice(idx(S, id), 1);
    say(S, p.name + ' leaves with ' + p.stack + ' (bought in ' + p.bought + ')');
    return null;
  }

  /* shift a player one seat earlier (dir -1) or later (dir 1) in the order of play */
  function movePlayer(S, id, dir) {
    if (S.phase !== 'idle') return 'Change seats between hands';
    var i = idx(S, id), j = i + dir; if (i < 0 || j < 0 || j >= S.players.length) return null;
    var t = S.players[i]; S.players[i] = S.players[j]; S.players[j] = t;
    return null;
  }

  function rebuy(S, id, amt) {
    var p = P(S, id); if (!p) return 'Player not found';
    amt = Math.floor(Number(amt)); if (!(amt > 0)) return 'Amount must be more than 0';
    if (p.inHand) return 'Add chips between hands';
    p.stack += amt; p.bought += amt; say(S, p.name + ' buys in ' + amt + ' more');
    return null;
  }

  function setBlinds(S, sb, bb) {
    sb = Math.floor(Number(sb)); bb = Math.floor(Number(bb));
    if (!(sb > 0 && bb >= sb)) return 'Big blind must be at least the small blind';
    if (S.phase !== 'idle') return 'Change blinds between hands';
    S.sb = sb; S.bb = bb; say(S, 'Blinds now ' + sb + ' / ' + bb);
    return null;
  }

  var api = { STREETS: STREETS, MAX_PLAYERS: MAX_PLAYERS, newTable: newTable, P: P, idx: idx, live: live, active: active,
    potTotal: potTotal, startHand: startHand, toCall: toCall, raiseRange: raiseRange, act: act, award: award,
    addPlayer: addPlayer, movePlayer: movePlayer, removePlayer: removePlayer, rebuy: rebuy, setBlinds: setBlinds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Engine = api;
})(this);
