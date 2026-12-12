// Admin jobs run from GitHub Actions with the service-account key (bypasses app rules).
// ACTION=real-setup : wipe demo data (matches, polls, fantasy, fans, lock) and write
//                     the 10 franchises with icons + 20 league fixtures.
import fs from "node:fs";
import vm from "node:vm";
import { GoogleAuth } from "google-auth-library";

const project = "ahore-mascon-cup-2026";
const ACTION = process.env.ACTION || "";
let key = process.env.KEY || "";
if (!key.trim().startsWith("{")) key = "{" + key;
const auth = new GoogleAuth({ credentials: JSON.parse(key), scopes: ["https://www.googleapis.com/auth/datastore", "https://www.googleapis.com/auth/cloud-platform"] });
const client = await auth.getClient();
const root = `projects/${project}/databases/(default)/documents`;
const api = `https://firestore.googleapis.com/v1/${root}`;
const call = async (method, url, data) => (await client.request({ method, url, data }).catch(e => { throw new Error(`${method} ${url} -> ${e.response?.status} ${JSON.stringify(e.response?.data?.error?.message || e.message)}`) })).data;

const enc = v => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, enc(x)])) } };
};
const commit = async writes => { for (let i = 0; i < writes.length; i += 400) await call("POST", `${api}:commit`, { writes: writes.slice(i, i + 400) }); };
const listIds = async col => { const out = []; let tok = ""; do { const r = await call("GET", `${api}/${col}?pageSize=300&mask.fieldPaths=__name__${tok ? "&pageToken=" + tok : ""}`); (r.documents || []).forEach(d => out.push(d.name)); tok = r.nextPageToken || ""; } while (tok); return out; };

const ctx = { window: {} }; vm.runInNewContext(fs.readFileSync("players.js", "utf8"), ctx);
const POOL = ctx.window.MASCON_POOL, PRESET = ctx.window.MASCON_TEAMS;
const uidGen = p => p + Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 7);
const poolPlayer = name => { const p = POOL.find(x => x.name.toLowerCase() === name.toLowerCase()); return p ? { id: uidGen("p"), name: p.name, reg: p.reg, role: p.role, age: p.age } : { id: uidGen("p"), name }; };
function roundRobin(ids) {
  const a = [...ids]; if (a.length % 2) a.push(null); const n = a.length, rounds = [];
  for (let r = 0; r < n - 1; r++) { const g = []; for (let i = 0; i < n / 2; i++) { const x = a[i], y = a[n - 1 - i]; if (x && y) g.push(r % 2 ? [y, x] : [x, y]); } rounds.push(g); a.splice(1, 0, a.pop()); }
  return rounds;
}

if (ACTION === "real-setup") {
  const del = [];
  for (const col of ["matches", "polls", "fantasy", "fans", "meta", "tournament"]) (await listIds(col)).forEach(n => del.push({ delete: n }));
  await commit(del); console.log("deleted", del.length, "documents");
  const DEF = { name: "Ahore Mascon Cup 2026", emergingAge: 21, overs: 12, xi: 11, minXi: 9, squad: 13, wideRuns: 1, nbRuns: 1, freeHit: true, noLbw: true, noLegBye: true, ptsWin: 2, ptsTie: 1, ptsNR: 1 };
  const teams = PRESET.map(t => ({ id: uidGen("t"), name: t.name, group: t.group, players: [poolPlayer(t.icon)] }));
  const w = [{ update: { name: `${root}/tournament/main`, fields: enc({ ...DEF, teams }).mapValue.fields } }];
  const rr = { A: roundRobin(teams.filter(t => t.group === "A").map(t => t.id)), B: roundRobin(teams.filter(t => t.group === "B").map(t => t.id)) };
  let no = 0;
  for (let r = 0; r < Math.max(rr.A.length, rr.B.length); r++) for (const g of ["A", "B"]) for (const [a, b] of rr[g][r] || []) {
    const id = uidGen("m");
    w.push({ update: { name: `${root}/matches/${id}`, fields: enc({ id, no: ++no, stage: g, a, b, status: "scheduled", inn: [], result: "", winner: null, overs: 12, upd: Date.now() }).mapValue.fields } });
  }
  await commit(w); console.log("created 10 teams and", no, "fixtures");
} else if (ACTION === "kids-teams") {
  // Create the kids tournament with its 4 teams (no players, no fixtures yet). Refuses if it already exists.
  const ex = await client.request({ method: "GET", url: `${api}/ktournament/main` }).then(() => true).catch(e => { if (e.response?.status === 404) return false; throw e; });
  if (ex) { console.log("::notice title=Kids::ktournament already exists, not touched"); }
  else {
    const DEF = { name: "Ahore Mascon Cup 2026 Kids", emergingAge: 21, overs: 12, xi: 11, minXi: 9, squad: 13, wideRuns: 1, nbRuns: 1, freeHit: true, noLbw: true, noLegBye: true, ptsWin: 2, ptsTie: 1, ptsNR: 1 };
    const teams = ["TITANS", "MPC CHALLENGERS", "KOTHARI XI", "YOUNG FIGHTERS"].map(n => ({ id: uidGen("t"), name: n, group: "A", players: [] }));
    await commit([{ update: { name: `${root}/ktournament/main`, fields: enc({ ...DEF, teams }).mapValue.fields } }]);
    console.log("::notice title=Kids::created 4 kids teams");
  }
} else if (ACTION === "status") {
  const c = {}; for (const col of ["tournament", "matches", "polls", "fantasy", "fans", "meta", "ktournament", "kmatches"]) c[col] = (await listIds(col)).length;
  console.log("::notice title=Firestore counts::" + JSON.stringify(c));
} else if (ACTION === "go-live-check") {
  const note = (t, m) => console.log(`::notice title=${t}::${m}`);
  const DOMAIN = "ahoremasconcup.github.io", SITE = `https://${DOMAIN}/`;
  // 1. Authorized domains for Firebase Auth
  try {
    const cfgUrl = `https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/config`;
    const cfg = await call("GET", cfgUrl);
    const doms = cfg.authorizedDomains || [];
    if (doms.includes(DOMAIN)) note("Auth domain", "already authorized: " + doms.join(", "));
    else { const r = await call("PATCH", cfgUrl + "?updateMask=authorizedDomains", { authorizedDomains: [...doms, DOMAIN] }); note("Auth domain", "ADDED. Now: " + (r.authorizedDomains || []).join(", ")); }
  } catch (e) { note("Auth domain FAILED", e.message.slice(0, 300)); }
  // 2. Live site serves the latest files
  for (const f of ["", "players.js", "config.js", "app.js"]) {
    try { const r = await fetch(SITE + f + "?t=" + Date.now()); const t = await r.text();
      note("Site " + (f || "index.html"), `${r.status} ${t.length} bytes${f === "players.js" ? " kidsSponsors=" + t.includes("MASCON_KIDS_SPONSORS") + " hundia=" + t.includes('"sponsor":"Smt Hulasi') : ""}${f === "app.js" ? " kids=" + t.includes("cup=kids") : ""}`);
    } catch (e) { note("Site " + f + " FAILED", e.message); }
  }
  // 3. Anonymous sign-in as a phone on the new site would do it (same API key, Referer = new site)
  try {
    const key = "AIzaSyBv8PYkcXsOSrNxsIkMVn-_EYo0Hrm0Yqg";
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${key}`, { method: "POST", headers: { "content-type": "application/json", Referer: SITE, Origin: `https://${DOMAIN}` }, body: JSON.stringify({ returnSecureToken: true }) });
    const j = await r.json(); note("Fan sign-in from new site", r.status + " " + (j.idToken ? "OK" : JSON.stringify(j.error || j).slice(0, 200)));
    if (j.localId) await call("POST", `https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:delete`, { localId: j.localId }).catch(() => {});
  } catch (e) { note("Fan sign-in FAILED", e.message); }
} else if (ACTION === "fixtures") {
  // Official league fixtures (1 Nov 2026 schedule): replaces the league matches with these 20, in order, with time and pitch.
  // Positions A1..A5 / B1..B5 = the order of each group's teams in players.js. Only allowed before any ball is bowled.
  const tdoc = await call("GET", `${api}/tournament/main`);
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const teams = dec({ mapValue: { fields: tdoc.fields } }).teams;
  const pos = {}; for (const g of ["A", "B"]) PRESET.filter(t => t.group === g).forEach((t, i) => { const tm = teams.find(x => x.name.toLowerCase() === t.name.toLowerCase()); if (!tm) throw new Error("team not in DB: " + t.name); pos[g + (i + 1)] = tm.id; });
  const T1 = ["07:30", "09:10", "10:50", "12:30", "13:50"];
  const D1 = [["A1","A2","B1","B2"],["A3","A4","B3","B4"],["A5","A1","B5","B1"],["A2","A3","B2","B3"],["A4","A5","B4","B5"]];
  const D2 = [["B3","B5","A3","A5"],["B2","B4","A2","A4"],["B1","B3","A1","A3"],["B2","B5","A2","A5"],["B1","B4","A1","A4"]];
  const rows = []; [["2026-11-29", D1], ["2026-12-06", D2]].forEach(([day, D]) => D.forEach((r, i) => { rows.push([day, T1[i], r[0], r[1], "Pitch 1"]); rows.push([day, T1[i], r[2], r[3], "Pitch 2"]); }));
  const existing = await listIds("matches");
  const live = []; for (const n of existing) { const d = await call("GET", `${api}/${n.split("/documents/")[1]}`); const st = d.fields?.status?.stringValue; if (st && !["scheduled", "setup"].includes(st)) live.push(n); }
  if (live.length) throw new Error("matches already started; refusing to replace fixtures");
  const w = [...existing.map(n => ({ delete: n })), ...(await listIds("polls")).map(n => ({ delete: n }))];
  rows.forEach(([day, t, a, b, pitch], i) => { const id = uidGen("m"); w.push({ update: { name: `${root}/matches/${id}`, fields: enc({ id, no: i + 1, stage: a[0], a: pos[a], b: pos[b], status: "scheduled", inn: [], result: "", winner: null, overs: 12, when: `${day}T${t}:00+05:30`, pitch, upd: Date.now() }).mapValue.fields } }); });
  await commit(w);
  console.log(`::notice title=Fixtures::${rows.length} league matches written. M1 ${rows[0].join(" ")} … M20 ${rows[19].join(" ")}`);
} else if (ACTION === "squads") {
  // Load the auction squads (squads-adults.json) into the tournament: each team's players in auction order.
  // A player already in the team (the icon) keeps his id; everyone else gets a new id. Refused once a ball is bowled.
  const SQ = JSON.parse(fs.readFileSync(".github/workflows/squads-adults.json", "utf8"));
  const lock = await client.request({ url: `${api}/meta/lock` }).then(() => true).catch(e => { if (e.response?.status === 404) return false; throw e; });
  if (lock) throw new Error("a ball has been bowled; refusing to replace squads");
  const tdoc = await call("GET", `${api}/tournament/main`);
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const tour = dec({ mapValue: { fields: tdoc.fields } });
  const norm = x => String(x || "").trim().toLowerCase();
  let total = 0;
  for (const sq of SQ) {
    const tm = tour.teams.find(t => norm(t.name) === norm(sq.team)); if (!tm) throw new Error("team not found: " + sq.team);
    const old = tm.players || [];
    tm.players = sq.players.map(p => { const o = old.find(x => norm(x.name) === norm(p.name)); const r = { id: o ? o.id : uidGen("p"), name: p.name, reg: p.reg, role: p.role }; if (p.age) r.age = p.age; return r; });
    total += tm.players.length;
  }
  await call("PATCH", `${api}/tournament/main?updateMask.fieldPaths=teams`, { fields: { teams: enc(tour.teams) } });
  console.log(`::notice title=Squads::${total} players loaded into ${SQ.length} teams: ${SQ.map(s => s.team + " " + s.players.length).join(", ")}`);
} else if (ACTION === "kids-fixtures") {
  // Kids cup (3 Dec 2026 decision): Kothari XI is now MIOT, 10 overs a side, 4 league matches on Sat 5 Dec at National
  // College Ground (reporting 9:00 AM). The final (13 Dec, APS Ground) is added by the scorer with New match.
  const tdoc = await call("GET", `${api}/ktournament/main`);
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : v.nullValue === null ? null : null));
  const k = dec({ mapValue: { fields: tdoc.fields } });
  const norm = x => String(x || "").trim().toUpperCase();
  k.teams.forEach(t => { if (norm(t.name) === "KOTHARI XI" || norm(t.name) === "MIOT") t.name = "MIOT MAVERICKS"; });
  // Squads from squads-kids.json (official squad sheet); ids kept for any player already present
  const SQ = JSON.parse(fs.readFileSync(".github/workflows/squads-kids.json", "utf8"));
  for (const s of SQ) { const tm = k.teams.find(t => norm(t.name) === s.team); if (!tm) throw new Error("kids team missing: " + s.team); const old = tm.players || [];
    tm.players = s.players.map(p => { const o = old.find(x => norm(x.name) === norm(p.name)); const r = { id: o ? o.id : uidGen("p"), name: p.name, role: p.role }; if (p.photo) r.photo = p.photo; return r; }); }
  const id = n => { const t = k.teams.find(x => norm(x.name) === n); if (!t) throw new Error("kids team missing: " + n); return t.id; };
  const live = []; for (const n of await listIds("kmatches")) { const d = await call("GET", `${api}/${n.split("/documents/")[1]}`); const st = d.fields?.status?.stringValue; if (st && !["scheduled", "setup"].includes(st)) live.push(n); }
  if (live.length) throw new Error("kids matches already started; refusing");
  const rows = [["TITANS", "MPC CHALLENGERS"], ["MIOT MAVERICKS", "YOUNG FIGHTERS"], ["TITANS", "MIOT MAVERICKS"], ["MPC CHALLENGERS", "YOUNG FIGHTERS"]];
  const w = [...(await listIds("kmatches")).map(n => ({ delete: n })), ...(await listIds("kpolls")).map(n => ({ delete: n }))];
  w.push({ update: { name: `${root}/ktournament/main`, fields: enc({ teams: k.teams, overs: 10 }).mapValue.fields }, updateMask: { fieldPaths: ["teams", "overs"] } });
  rows.forEach(([a, b], i) => { const mid = uidGen("m"); w.push({ update: { name: `${root}/kmatches/${mid}`, fields: enc({ id: mid, no: i + 1, stage: "A", a: id(a), b: id(b), status: "scheduled", inn: [], result: "", winner: null, overs: 10, when: "2026-12-05T09:00:00+05:30", pitch: "National College Ground", upd: Date.now() }).mapValue.fields } }); });
  await commit(w);
  console.log(`::notice title=Kids fixtures::MIOT Mavericks, overs 10, squads ${k.teams.map(t => t.name + " " + (t.players || []).length).join(", ")}, ${rows.length} matches: ` + rows.map((r, i) => `M${i + 1} ${r[0]} v ${r[1]}`).join(" · "));
} else if (ACTION === "kids-squads") {
  // Update only the kids squads (names, roles, photos) from squads-kids.json; player ids are kept, matches untouched.
  const tdoc = await call("GET", `${api}/ktournament/main`);
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const k = dec({ mapValue: { fields: tdoc.fields } }); const norm = x => String(x || "").trim().toUpperCase();
  const SQ = JSON.parse(fs.readFileSync(".github/workflows/squads-kids.json", "utf8"));
  for (const s of SQ) { const tm = k.teams.find(t => norm(t.name) === s.team); if (!tm) throw new Error("kids team missing: " + s.team); const old = tm.players || [];
    tm.players = s.players.map(p => { const o = old.find(x => norm(x.name) === norm(p.name)); const r = { id: o ? o.id : uidGen("p"), name: p.name, role: p.role }; if (p.photo) r.photo = p.photo; return r; }); }
  await call("PATCH", `${api}/ktournament/main?updateMask.fieldPaths=teams`, { fields: { teams: enc(k.teams) } });
  console.log(`::notice title=Kids squads::${k.teams.map(t => t.name + " " + t.players.length + " (" + t.players.filter(p => p.photo).length + " photos)").join(", ")}`);
} else if (ACTION === "kids-check") {
  // Read-only match-day check of the kids cup: squads, photos, fixtures.
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const nm = Object.fromEntries(t.teams.map(x => [x.id, x.name]));
  console.log(`::notice title=Kids setup::overs ${t.overs}, xi ${t.xi ?? "default"}, stage ${t.stage ?? "-"} | ${t.teams.map(x => `${x.name} grp ${x.group ?? "-"} ${x.players.length}p/${x.players.filter(p => p.photo).length}ph`).join(" | ")}`);
  const ms = []; for (const n of await listIds("kmatches")) ms.push(dec({ mapValue: { fields: (await call("GET", `${api}/${n.split("/documents/")[1]}`)).fields } }));
  ms.sort((a, b) => a.no - b.no);
  console.log(`::notice title=Kids matches (${ms.length})::${ms.map(m => `#${m.no} ${m.stage} ${nm[m.a] ?? "??" + m.a} v ${nm[m.b] ?? "??" + m.b} ${m.status} ${m.overs}ov ${m.when} ${m.pitch} inn${(m.inn || []).length}`).join(" || ")}`);
} else if (ACTION === "kids-xi") {
  // Kids: whole squad can play. Set players-per-side max to the biggest squad (13).
  await call("PATCH", `${api}/ktournament/main?updateMask.fieldPaths=xi`, { fields: { xi: { integerValue: "13" } } });
  console.log("::notice title=Kids XI::Players per side max set to 13");
} else if (ACTION === "kids-reset1") {
  // Wipe kids Match 1 back to before the toss (asked by organiser on match day).
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = await call("GET", `${api}/${path}`); const f = d.fields;
    if (+f.no.integerValue !== 1) continue;
    const keep = {}; for (const k of ["id", "no", "stage", "a", "b", "overs", "when", "pitch"]) if (f[k]) keep[k] = f[k];
    Object.assign(keep, { status: { stringValue: "scheduled" }, inn: { arrayValue: {} }, result: { stringValue: "" }, winner: { nullValue: null }, upd: { integerValue: String(Date.now()) } });
    await call("PATCH", `${api}/${path}`, { fields: keep });
    console.log(`::notice title=Reset::Match 1 reset (was ${f.status.stringValue}, ${(f.inn.arrayValue.values || []).length} innings)`); }
} else if (ACTION === "kids-dump2") {
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } });
  const yf = t.teams.find(x => x.name === "YOUNG FIGHTERS"); console.log("::notice title=YF::" + yf.id + " " + yf.players.map(p => p.id + "=" + p.name).join(", "));
  const mi = t.teams.find(x => x.name === "MIOT MAVERICKS"); console.log("::notice title=MIOT::" + mi.id + " " + mi.players.map(p => p.id + "=" + p.name).join(", "));
  for (const n of await listIds("kmatches")) { const d = dec({ mapValue: { fields: (await call("GET", `${api}/${n.split("/documents/")[1]}`)).fields } }); if (d.no !== 2) continue;
    const s = JSON.stringify({ ...d, inn: (d.inn || []).map(i => ({ ...i, balls: undefined })) }); console.log("::notice title=M2 meta::" + s.slice(0, 3000));
    (d.inn || []).forEach((i, k) => console.log(`::notice title=M2 inn${k} balls::` + JSON.stringify(i.balls).slice(0, 6000))); }
} else if (ACTION === "kids-fix2") {
  // Match 2 fixes asked on match day: (1) YF captain Manan was scored as Evaan Chopra -> add Manan, move Evaan's entries to him;
  // (2) 1st innings: swap the bowlers of over 1 and over 2 (incl. the caught-and-bowled fielder in over 2).
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } });
  const yf = t.teams.find(x => x.name === "YOUNG FIGHTERS"); const EV = "pv7yvjztul";
  let man = yf.players.find(p => p.name === "Manan (Captain)");
  if (!man) { man = { id: uidGen("p"), name: "Manan (Captain)", role: "AR" }; yf.players.push(man);
    await call("PATCH", `${api}/ktournament/main?updateMask.fieldPaths=teams`, { fields: { teams: enc(t.teams) } }); }
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 2) continue;
    let moved = 0; const sw = x => { if (x === EV) { moved++; return man.id } return x };
    for (const inn of d.inn) { inn.balls.forEach(b => { b.s = sw(b.s); b.ns = sw(b.ns); b.bw = sw(b.bw); if (b.w) { b.w.out = sw(b.w.out); b.w.f = sw(b.w.f) } });
      if (inn.cur) for (const k of ["s", "ns", "bw"]) inn.cur[k] = sw(inn.cur[k]); if (inn.open) inn.open = inn.open.map(sw); }
    for (const k in d.xi) d.xi[k] = d.xi[k].map(x => x === EV ? man.id : x);
    // swap over 1 / over 2 bowlers, innings 1
    const i0 = d.inn[0]; let legal = 0; const ov = i0.balls.map(b => { const o = Math.floor(legal / 6); if (b.t !== "wd" && b.t !== "nb") legal++; return o; });
    const b1 = i0.balls.find((b, i) => ov[i] === 0).bw, b2 = i0.balls.find((b, i) => ov[i] === 1).bw; let swapped = 0;
    i0.balls.forEach((b, i) => { if (ov[i] > 1) return; const x = y => y === b1 ? b2 : y === b2 ? b1 : y; b.bw = x(b.bw); if (b.w && b.w.f && (b.w.f === b1 || b.w.f === b2)) b.w.f = x(b.w.f); swapped++; });
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=xi&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), xi: enc(d.xi), upd: enc(Date.now()) } });
    console.log(`::notice title=Fix M2::Manan added (${man.id}), ${moved} Evaan entries moved; overs 1-2 bowlers swapped (${b1} <-> ${b2}) on ${swapped} balls`); }
} else if (ACTION === "kids-bat2") {
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const nm = {}; t.teams.forEach(x => x.players.forEach(p => nm[p.id] = p.name));
  for (const n of await listIds("kmatches")) { const d = dec({ mapValue: { fields: (await call("GET", `${api}/${n.split("/documents/")[1]}`)).fields } }); if (d.no !== 2) continue;
    d.inn.forEach((inn, k) => { const bat = {}, bw = {}; inn.balls.forEach(b => { if (b.t !== "wd") { bat[b.s] = bat[b.s] || [0, 0, ""]; bat[b.s][0] += b.t === "run" || b.t === "nb" ? (b.t === "nb" ? (b.bat || 0) : b.r || 0) : 0; bat[b.s][1]++ } if (b.w) { bat[b.w.out] = bat[b.w.out] || [0, 0, ""]; bat[b.w.out][2] = "OUT " + b.w.k } bw[b.bw] = (bw[b.bw] || 0) + 1 });
      console.log(`::notice title=M2 inn${k + 1} batting::` + Object.entries(bat).map(([i, v]) => `${nm[i] || i} ${v[0]}(${v[1]}) ${v[2]}`).join(" | ") + " || cur " + [inn.cur?.s, inn.cur?.ns].map(i => nm[i] || i).join(", ") + " || bowlers " + Object.entries(bw).map(([i, v]) => `${nm[i] || i}:${v}`).join(", ")) }); }
} else if (ACTION === "kids-wk1") {
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const nm = {}; t.teams.forEach(x => x.players.forEach(p => nm[p.id] = p.name));
  for (const n of await listIds("kmatches")) { const d = dec({ mapValue: { fields: (await call("GET", `${api}/${n.split("/documents/")[1]}`)).fields } }); if (d.no !== 1) continue;
    console.log(`::notice title=M1 status::${d.status} ${d.result} inn ${d.inn.length}`);
    d.inn.forEach((inn, k) => { let legal = 0; const w = []; inn.balls.forEach((b, i) => { const o = Math.floor(legal / 6), bl = legal % 6 + 1; if (b.t !== "wd" && b.t !== "nb") legal++; if (b.w) w.push(`${o}.${bl} [${i}] ${nm[b.bw]} -> ${nm[b.w.out]} kind=${b.w.k}${b.w.f ? " f=" + nm[b.w.f] : ""}`) });
      console.log(`::notice title=M1 inn${k + 1} wickets::` + w.join(" | ")) }); }
} else if (ACTION === "kids-fix1") {
  // Match 1, 2nd innings, over 9 as given by organiser: 8.3 Pravesh bowled; 8.4 dot to Arham; 8.5 Arham bowled; 8.6 dot (8.2 mode pending).
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 1) continue;
    const B = d.inn[1].balls; const [b3, b4, b5, b6] = [B[54], B[55], B[56], B[57]];
    if (!(b3.w && b3.w.k === "x" && b4.w && b4.w.k === "b" && !b5.w && !b6.w && b4.bw === b5.bw)) throw new Error("over 9 not as expected: " + JSON.stringify([b3, b4, b5, b6]));
    const arham = b4.s; b3.w.k = "b";
    B[55] = { t: "run", r: 0, s: arham, ns: b4.ns, bw: b4.bw };
    B[56] = { t: "run", r: 0, s: arham, ns: b4.ns, bw: b4.bw, w: { k: "b", out: arham } };
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), upd: enc(Date.now()) } });
    console.log("::notice title=Fix M1::8.3 bowled, 8.4 dot to Arham, 8.5 Arham bowled, 8.6 dot"); }
} else if (ACTION === "kids-fix1b") {
  // Match 1, 2nd innings 8.2: Kiaan Gadiya bowled (was Other).
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 1) continue;
    const b = d.inn[1].balls[53]; if (!(b.w && b.w.k === "x")) throw new Error("8.2 not as expected " + JSON.stringify(b)); b.w.k = "b";
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), upd: enc(Date.now()) } });
    console.log("::notice title=Fix M1::8.2 Kiaan bowled"); }
} else if (ACTION === "kids-fix2b") {
  // Match 2, YF batting: swap Manan Dugar <-> Vansh Kataria (Vansh opened, Manan came later). Remove the extra "Manan (Captain)", restore Evaan in the XI.
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const MAN = "pv7yvuaw1e", VAN = "pv7yvp03lg", EV = "pv7yvjztul";
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const yf = t.teams.find(x => x.name === "YOUNG FIGHTERS");
  const extra = yf.players.find(p => p.name === "Manan (Captain)"); if (extra) { yf.players = yf.players.filter(p => p !== extra); await call("PATCH", `${api}/ktournament/main?updateMask.fieldPaths=teams`, { fields: { teams: enc(t.teams) } }); }
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 2) continue;
    const inn = d.inn.find(i => i.bat === yf.id); const sw = x => x === MAN ? VAN : x === VAN ? MAN : x; let k = 0;
    inn.balls.forEach(b => { b.s = sw(b.s); b.ns = sw(b.ns); if (b.w) b.w.out = sw(b.w.out); k++ }); if (inn.open) inn.open = inn.open.map(sw); if (inn.cur) { inn.cur.s = sw(inn.cur.s); inn.cur.ns = sw(inn.cur.ns) }
    if (extra) for (const tk in d.xi) d.xi[tk] = d.xi[tk].map(x => x === extra.id ? EV : x);
    if (extra) for (const i of d.inn) i.balls.forEach(b => { for (const f of ["s", "ns", "bw"]) if (b[f] === extra.id) b[f] = EV; if (b.w) { if (b.w.out === extra.id) b.w.out = EV; if (b.w.f === extra.id) b.w.f = EV } });
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=xi&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), xi: enc(d.xi), upd: enc(Date.now()) } });
    console.log(`::notice title=Fix M2::Manan/Vansh swapped in YF batting (${k} balls); extra Manan removed: ${!!extra}`); }
} else if (ACTION === "kids-fix2c") {
  // Match 2, 2nd innings: the bowler with 3 overs gives his 2nd over to the bowler with 1 over.
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const nm = {}; t.teams.forEach(x => x.players.forEach(p => nm[p.id] = p.name));
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 2) continue;
    const inn = d.inn[1]; let legal = 0; const ov = inn.balls.map(b => { const o = Math.floor(legal / 6); if (b.t !== "wd" && b.t !== "nb") legal++; return o; });
    const byOver = []; inn.balls.forEach((b, i) => { byOver[ov[i]] = byOver[ov[i]] || b.bw });
    const done = Math.floor(legal / 6); const cnt = {}; byOver.slice(0, done).forEach(b => cnt[b] = (cnt[b] || 0) + 1);
    console.log("::notice title=M2 inn2 before::" + byOver.map((b, i) => `O${i + 1} ${nm[b]}`).join(", ") + ` | legal ${legal} | cur bowler ${nm[inn.cur?.bw]}`);
    if (inn.cur?.bw && byOver[done] === inn.cur.bw) cnt[inn.cur.bw] = (cnt[inn.cur.bw] || 0) + 1; // count the over in progress
    const three = Object.keys(cnt).filter(b => cnt[b] === 3), one = Object.keys(cnt).filter(b => cnt[b] === 1);
    if (three.length !== 1 || one.length !== 1) throw new Error(`need exactly one 3-over and one 1-over bowler: 3=${three.map(b => nm[b])} 1=${one.map(b => nm[b])}`);
    const second = byOver.map((b, i) => [b, i]).filter(([b]) => b === three[0])[1][1];
    inn.balls.forEach((b, i) => { if (ov[i] === second) b.bw = one[0] });
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), upd: enc(Date.now()) } });
    console.log(`::notice title=Fix M2 inn2::Over ${second + 1}: ${nm[three[0]]} -> ${nm[one[0]]}`); }
} else if (ACTION === "kids-overs2") {
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const nm = {}; t.teams.forEach(x => x.players.forEach(p => nm[p.id] = p.name));
  for (const n of await listIds("kmatches")) { const d = dec({ mapValue: { fields: (await call("GET", `${api}/${n.split("/documents/")[1]}`)).fields } }); if (d.no !== 2) continue;
    console.log("::notice title=M2 result::" + d.result);
    d.inn.forEach((inn, k) => { let legal = 0; const O = []; inn.balls.forEach((b, i) => { const o = Math.floor(legal / 6); if (b.t !== "wd" && b.t !== "nb") legal++; (O[o] = O[o] || []).push(`${nm[b.bw].split(" ")[0]}:${b.t === "run" ? b.r : b.t + (b.r ? "+" + b.r : "")}${b.w ? "W" : ""}#${i}`) });
      console.log(`::notice title=M2 inn${k + 1} overs::` + O.map((x, i) => `O${i + 1} ` + x.join(" ")).join(" || ")) }); }
} else if (ACTION === "kids-fix2d") {
  // Match 2, YF innings over 10: Mivan bowled the first 3 legal balls, Chayan Chopra finished the over (last 3 balls).
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const MIV = "pv7yviq751", CHA = "pv7yv7ijla";
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 2) continue;
    const B = d.inn[0].balls; if (B.length !== 87 || ![83, 84, 85, 86].every(i => B[i].bw === MIV) || B[84].r !== 2) throw new Error("over 10 not as expected");
    [84, 85, 86].forEach(i => B[i].bw = CHA);
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), upd: enc(Date.now()) } });
    console.log("::notice title=Fix M2::Over 10 split: Mivan 9.1-9.3, Chayan 9.4-9.6"); }
} else if (ACTION === "kids-fix2d") {
  // Match 2, YF innings, over 10: Mivan bowled the first 3 legal balls, Chayan Chopra the last 3 (split over).
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const MIV = "pv7yviq751", CHA = "pv7yv7ijla";
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = dec({ mapValue: { fields: (await call("GET", `${api}/${path}`)).fields } }); if (d.no !== 2) continue;
    const inn = d.inn[0]; let legal = 0, k = 0; inn.balls.forEach(b => { const before = legal; if (b.t !== "wd" && b.t !== "nb") legal++;
      if (b.bw === MIV && before >= 57 && before < 60 && legal > 57) { b.bw = CHA; k++ } });
    if (k !== 3) throw new Error("expected 3 balls, got " + k);
    await call("PATCH", `${api}/${path}?updateMask.fieldPaths=inn&updateMask.fieldPaths=upd`, { fields: { inn: enc(d.inn), upd: enc(Date.now()) } });
    console.log("::notice title=Fix M2::Over 10 split: Mivan 9.1-9.3, Chayan 9.4-9.6"); }
} else if (ACTION === "kids-export") {
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const out = { ktournament: { main: dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }) }, kmatches: {} };
  for (const n of await listIds("kmatches")) { const id = n.split("/").pop(); out.kmatches[id] = dec({ mapValue: { fields: (await call("GET", `${api}/kmatches/${id}`)).fields } }); }
  fs.writeFileSync("dump.json", JSON.stringify(out)); console.log("::notice title=Export::" + Object.keys(out.kmatches).length + " matches");
} else if (ACTION === "kids-reset4") {
  // Wipe kids Match 4 back to before the toss (asked by organiser on match day).
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = await call("GET", `${api}/${path}`); const f = d.fields;
    if (+f.no.integerValue !== 4) continue;
    const keep = {}; for (const k of ["id", "no", "stage", "a", "b", "overs", "when", "pitch"]) if (f[k]) keep[k] = f[k];
    Object.assign(keep, { status: { stringValue: "scheduled" }, inn: { arrayValue: {} }, result: { stringValue: "" }, winner: { nullValue: null }, upd: { integerValue: String(Date.now()) } });
    await call("PATCH", `${api}/${path}`, { fields: keep });
    console.log(`::notice title=Reset::Match 4 reset (was ${f.status.stringValue}, ${(f.inn.arrayValue.values || []).length} innings)`); }
} else if (ACTION === "kids-recover4") {
  // Put Match 4 back exactly as it was one second before the mistaken reset (Firestore keeps 1 hour of history).
  const AT = "2026-12-05T07:47:57Z";
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const now = await call("GET", `${api}/${path}`);
    const no = +now.fields.no.integerValue; if (no !== 4 && no !== 3) continue;
    const old = await call("GET", `${api}/${path}?readTime=${AT}`);
    const balls = d => ((d.fields.inn?.arrayValue?.values) || []).map(v => (v.mapValue.fields.balls?.arrayValue?.values || []).length);
    console.log(`::notice title=Match ${no}::now ${now.fields.status.stringValue} balls ${balls(now)} | at ${AT}: ${old.fields.status.stringValue} balls ${balls(old)}`);
    if (no === 4) { const f = old.fields; f.upd = { integerValue: String(Date.now()) }; await call("PATCH", `${api}/${path}`, { fields: f }); console.log("::notice title=Recovered::Match 4 restored"); } }
} else if (ACTION === "kids-reset3") {
  // Wipe kids Match 3 back to before the toss (asked by organiser on match day).
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = await call("GET", `${api}/${path}`); const f = d.fields;
    if (+f.no.integerValue !== 3) continue;
    const keep = {}; for (const k of ["id", "no", "stage", "a", "b", "overs", "when", "pitch"]) if (f[k]) keep[k] = f[k];
    Object.assign(keep, { status: { stringValue: "scheduled" }, inn: { arrayValue: {} }, result: { stringValue: "" }, winner: { nullValue: null }, upd: { integerValue: String(Date.now()) } });
    await call("PATCH", `${api}/${path}`, { fields: keep });
    console.log(`::notice title=Reset::Match 3 reset (was ${f.status.stringValue}, ${(f.inn.arrayValue.values || []).length} innings)`); }
} else if (ACTION === "kids-cards") {
  // Read-only: compact batting/bowling card per innings for every kids match that has balls.
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const nm = {}, tn = {}; t.teams.forEach(x => { tn[x.id] = x.name; x.players.forEach(p => nm[p.id] = p.name) });
  for (const n of await listIds("kmatches")) { const d = dec({ mapValue: { fields: (await call("GET", `${api}/${n.split("/documents/")[1]}`)).fields } }); if (d.no < 3) continue;
    console.log(`::notice title=M${d.no} ${tn[d.a]} v ${tn[d.b]}::status ${d.status} | ${d.result || ""} | upd ${new Date(d.upd).toISOString()}`);
    (d.inn || []).forEach((inn, k) => { let R = 0, W = 0, L = 0; const bat = {}, ord = [], bw = {}; const B = x => { if (x && !bat[x]) { bat[x] = [0, 0, ""]; ord.push(x) } };
      (inn.open || []).forEach(B); const O = [];
      inn.balls.forEach(b => { B(b.s); B(b.ns); const o = Math.floor(L / 6); const r = b.t === "wd" || b.t === "nb" ? 1 + (b.r || 0) : (b.r || 0); R += r;
        if (b.t === "run" || b.t === "nb") bat[b.s][0] += b.r || 0; if (b.t !== "wd") bat[b.s][1]++; if (b.t !== "wd" && b.t !== "nb") L++;
        (O[o] = O[o] || { bw: b.bw, s: [] }).s.push((b.t === "run" ? String(b.r) : b.t + (b.r ? b.r : "")) + (b.w ? "W" : ""));
        bw[b.bw] = bw[b.bw] || [0, 0, 0]; if (b.t !== "wd" && b.t !== "nb") bw[b.bw][0]++; if (b.t !== "bye" && b.t !== "lb") bw[b.bw][1] += r;
        if (b.w) { W++; B(b.w.out); bat[b.w.out][2] = b.w.k; if (b.w.k !== "ro" && b.w.k !== "x") bw[b.bw][2]++ } });
      console.log(`::notice title=M${d.no} inn${k + 1} ${tn[inn.bat]} ${R}/${W} (${Math.floor(L / 6)}.${L % 6})::BAT ` + ord.map(x => `${nm[x]} ${bat[x][0]}(${bat[x][1]})${bat[x][2] ? " " + bat[x][2] : ""}`).join(", ") + " || BOWL " + Object.entries(bw).map(([x, v]) => `${nm[x]} ${Math.floor(v[0] / 6)}.${v[0] % 6}-${v[1]}-${v[2]}`).join(", ") + " || OVERS " + O.map((o, i) => `${i + 1}:${nm[o.bw].split(" ")[0]}[${o.s.join(" ")}]`).join(" "));
    }); }
} else if (ACTION === "kids-m3") {
  // Enter Match 3 (Titans v MIOT) from the paper scorebook. Refuses if the app already has balls for it.
  const M3 = JSON.parse(fs.readFileSync(".github/workflows/m3.json", "utf8"));
  for (const n of await listIds("kmatches")) { const path = n.split("/documents/")[1]; const d = await call("GET", `${api}/${path}`); if (+d.fields.no.integerValue !== 3) continue;
    const has = (d.fields.inn?.arrayValue?.values || []).some(v => (v.mapValue.fields.balls?.arrayValue?.values || []).length);
    if (has && !String(d.fields.result?.stringValue || "").startsWith("MIOT MAVERICKS won by 8 wickets")) throw new Error("Match 3 already has balls in the app - not overwriting");
    const f = {}; for (const [k, v] of Object.entries(M3)) f[k] = enc(v); f.upd = enc(Date.now());
    await call("PATCH", `${api}/${path}?` + [...Object.keys(f)].map(k => "updateMask.fieldPaths=" + k).join("&"), { fields: f });
    console.log("::notice title=Match 3::Entered from scorebook: " + M3.result); }
} else if (ACTION === "kids-final") {
  // Add the kids Final (MIOT Mavericks v MPC Challengers, Sun 13 Dec, APS Ground). Refuses if a final already exists.
  const dec = v => v.stringValue ?? (v.integerValue !== undefined ? +v.integerValue : v.doubleValue ?? v.booleanValue ?? (v.arrayValue ? (v.arrayValue.values || []).map(dec) : v.mapValue ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null));
  const t = dec({ mapValue: { fields: (await call("GET", `${api}/ktournament/main`)).fields } }); const id = n => { const x = t.teams.find(y => y.name === n); if (!x) throw new Error("no team " + n); return x.id };
  for (const n of await listIds("kmatches")) { const d = await call("GET", `${api}/${n.split("/documents/")[1]}`); if (d.fields?.stage?.stringValue === "F") throw new Error("A final already exists"); }
  const mid = uidGen("m");
  await call("PATCH", `${api}/kmatches/${mid}`, { fields: enc({ id: mid, no: 5, stage: "F", a: id("MIOT MAVERICKS"), b: id("MPC CHALLENGERS"), status: "scheduled", inn: [], result: "", winner: null, overs: 10, when: "2026-12-13T09:00:00+05:30", pitch: "APS Ground", upd: Date.now() }).mapValue.fields });
  console.log(`::notice title=Final added::Match 5 Final: MIOT MAVERICKS v MPC CHALLENGERS, Sun 13 Dec, APS Ground, 10 overs (${mid})`);
} else if (ACTION === "restore") {
  // Put back records from a backup file (fetched from the backups branch into restore.json by the workflow).
  // Only overwrites the collections listed in COLS (default: teams, matches and meta, adults + kids). Never deletes anything.
  const file = JSON.parse(fs.readFileSync("restore.json", "utf8"));
  const want = (process.env.COLS || "tournament,matches,meta").split(",").map(x => x.trim()).filter(Boolean).flatMap(c => [c, "k" + c]);
  const w = []; const done = {};
  for (const col of want) { const docs = file.data?.[col]; if (!docs) continue; done[col] = 0;
    for (const [id, fields] of Object.entries(docs)) { w.push({ update: { name: `${root}/${col}/${id}`, fields } }); done[col]++; } }
  await commit(w);
  console.log(`::notice title=Restored from ${file.at}::${JSON.stringify(done)}`);
} else { console.error("Unknown ACTION", ACTION); process.exit(1); }
