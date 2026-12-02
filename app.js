"use strict";
const CIV = { 火: "#e5534b", 水: "#3b8fe0", 自然: "#3fae55", 光: "#e8c840", 闇: "#6b4f8a" };
const SAMPLE_DECK = `4 火炎のドラゴン兵 / 2 / 火
4 疾風のブレイザー / 3 / 火
4 灼熱ドラゴン王 / 6 / 火
4 深海のスパイ / 2 / 水
4 アクア・サーファー風 / 5 / 水
4 波紋のエンジニア / 3 / 水
4 森の大地ゴーレム / 4 / 自然
4 マナ育ての精霊 / 2 / 自然
4 光の守護者 / 3 / 光
4 闇の暗殺者 / 4 / 闇`;
const DECK_TEMPLATE = `# 1行に「枚数 画像のURL」を書きます（# で始まる行は無視されます）
# 例: 4 https://example.com/card1.jpg
# 下はお試し用のカード（画像なし）です。消して書きかえてください
` + SAMPLE_DECK;
const CFG = window.CARDGAME_CONFIG;
// 裏面の標準画像（スリーブ画像を設定していないとき）。GRのカードは別の裏面
if (CFG.defaultBack) document.documentElement.style.setProperty("--back-default", `url("${CFG.defaultBack}")`);
if (CFG.defaultGrBack) document.documentElement.style.setProperty("--back-gr", `url("${CFG.defaultGrBack}")`);
const $ = s => document.querySelector(s);

// 盤面の座標はカードの中心。自分側の半分の中で x:0〜1（左→右）, y:0〜1（中央線→自分の手前）
const DECK_POS = { x: 0.745, y: 0.52 };   // シールドと墓地のあいだ
const GUIDES = [
  { key: "battle", name: "バトルゾーン", r: [0.008, 0.015, 0.992, 0.33] },
  { key: "shield", name: "シールド", r: [0.008, 0.345, 0.66, 0.665] },
  { key: "grave", name: "墓地", r: [0.83, 0.345, 0.992, 0.665] },
  // 超次元ゾーンは墓地のさらに右、盤面の外にはみ出して置く（相手の画面では左にはみ出す）
  { key: "hyper", name: "超次元", r: [1.012, 0.345, 1.172, 0.665], outside: true },
  // 一時置き場は左の余白（相手の画面では右）。置いたカードは大きく表示する
  { key: "temp", name: "一時置き場", r: [-0.172, 0.015, -0.012, 0.99], outside: true },
  // GRゾーン（GR専用の山札）は超次元の下、盤面の外
  { key: "gr", name: "GR", r: [1.012, 0.68, 1.172, 0.99], outside: true },
  { key: "mana", name: "マナゾーン", r: [0.008, 0.68, 0.992, 0.99] },
];
// この3つの枠に置いたカードは吸いついて自動で並ぶ
const SNAP = ["shield", "mana", "grave", "hyper", "temp"];
const GR_POS = { x: 1.092, y: 0.845 };
const BIG = 1.8;   // 一時置き場のカードの大きさ（ふつうの何倍か）
const PILES = ["grave", "hyper"];   // 1つの山に重ねて、押すと一覧が開くゾーン
const PILE_NAME = { grave: "墓地", hyper: "超次元ゾーン" };
function zoneAt(x, y) {
  const g = GUIDES.find(g => SNAP.includes(g.key) && x >= g.r[0] && x <= g.r[2] && y >= g.r[1] && y <= g.r[3]);
  return g ? g.key : null;
}

let session = { room: null, seat: 0, name: "" };
let sb = null, channel = null, publishTimer = null;
let opp = null, oppOnline = false;
let selected = null;   // 選択中の場のカードID
let draggingId = null;

function emptyState() { return { cards: {}, deck: [], gr: [], hand: [], table: {}, zTop: 1 }; }
let state = emptyState();

const saveKey = () => `cardgame2:${session.room || "solo"}:${session.seat}`;
function save() { if (session.spectator) return; try { localStorage.setItem(saveKey(), JSON.stringify(state)); } catch (e) {} schedulePublish(); }
function loadLocal() {
  try { const d = JSON.parse(localStorage.getItem(saveKey())); if (d && d.table) { state = { ...emptyState(), ...d }; return true; } } catch (e) {}
  return false;
}
// 自分の操作はすべて update を通る。その前の状態を覚えておいて「1つ戻る」で戻せるようにする
const undoStack = [];
function updateUndoUi() {
  const btn = $("#btnUndo"), badge = $("#undoBadge");
  if (btn) btn.disabled = !undoStack.length;
  if (badge) { badge.textContent = undoStack.length; badge.classList.toggle("hidden", !undoStack.length); }
}
function update(fn) {
  undoStack.push(JSON.stringify(state)); if (undoStack.length > 60) undoStack.shift();
  fn(); save(); render();
}
function undo() {
  if (session.spectator) return;
  if (!undoStack.length) { toast("これ以上戻せません"); return; }
  state = JSON.parse(undoStack.pop());
  selected = null; tableSel.clear(); handPicks.clear();
  if (peek) { peek = null; peekPick = null; $("#peekModal").classList.remove("open"); }
  save(); render(); toast("1つ戻しました");
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
function newId() { return "c" + Math.random().toString(36).slice(2, 10); }
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.style.display = "block"; clearTimeout(toast.tm); toast.tm = setTimeout(() => t.style.display = "none", 2200); }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const cardName = id => state.cards[id]?.name ? `「${state.cards[id].name}」` : "このカード";

// ---------- カードの移動 ----------
function takeOut(id) {
  state.deck = state.deck.filter(x => x !== id);
  state.gr = state.gr.filter(x => x !== id);
  state.hand = state.hand.filter(x => x !== id);
  const was = state.table[id]; delete state.table[id];
  // 重なりのいちばん下（slot / bslot の持ち主）が抜けたら、残りのうち一番下のカードを新しい持ち主にする
  for (const key of ["slot", "bslot"]) {
    const rest = Object.entries(state.table).filter(([i, t]) => t[key] === id && i !== id);
    if (!rest.length) continue;
    const root = rest.reduce((a, b) => a[1].z <= b[1].z ? a : b)[0];
    for (const [, t] of rest) t[key] = root;
  }
  return was;
}
// 重なり（同じ山）の目印。シールドは slot、バトルゾーンは bslot
const stackKey = t => t.zone === "shield" ? "s:" + (t.slot || t.id) : !t.zone ? "b:" + (t.bslot || t.id) : null;
function stackOf(id) {
  const k = stackKey({ id, ...state.table[id] });
  return Object.entries(state.table).filter(([i, t]) => stackKey({ id: i, ...t }) === k).map(([i]) => i);
}
// cards: [{id, zone, slot, bslot, z}] → 2枚以上の重なりの一番上のカード id ごとの枚数
function stackCounts(cards) {
  const g = {};
  for (const c of cards) { const k = stackKey(c); if (k) (g[k] = g[k] || []).push(c); }
  const out = {};
  for (const list of Object.values(g)) if (list.length > 1) out[list.reduce((a, b) => a.z >= b.z ? a : b).id] = list.length;
  return out;
}
function addStackBadge(el, n) {
  if (!n) return;
  const b = document.createElement("div"); b.className = "stack-count"; b.textContent = `${n}枚`; el.appendChild(b);
}
// カードの上に落とすとき、カードの下 1/3 なら「下に重ねる」
function stackUnder(baseId, y) {
  const el = document.querySelector(`#myHalf .card[data-id="${baseId}"]`); if (!el) return false;
  const r = el.getBoundingClientRect(); return y > r.top + r.height * 0.67;
}
function toTable(id, x, y, zone = null, slot = null) {
  const fromDeck = state.deck.includes(id);
  const was = takeOut(id);
  // 山札から出したカードは裏向き、手札から出したカードは表向き。
  // 吸いつく枠に入れたときは、シールドは裏向き・マナと墓地は表向きにそろえる
  let faceUp = was ? was.faceUp : !fromDeck;
  if (zone === "shield") faceUp = false;
  if (zone === "mana" || PILES.includes(zone)) faceUp = true;
  state.table[id] = {
    x: clamp(x, 0.03, 0.97), y: clamp(y, 0.04, 0.96), z: ++state.zTop, zone,
    // D2フィールドの「発動」（180°）はバトルゾーンを出たら戻す
    tapped: was && !PILES.includes(zone) && zone !== "shield" && !(zone && state.cards[id].d2) ? was.tapped : false,
    faceUp,
    // シールドは「どの山に重なっているか」を slot で持つ（1枚だけなら自分のID）
    slot: zone === "shield" ? (slot || id) : null,
    // バトルゾーンで重ねたカードは、いちばん下のカードのIDを bslot に持つ（進化など）
    bslot: !zone && slot ? slot : null,
    side: was ? was.side || 0 : 0,   // 両面カードの向き（0=表面, 1=裏面）
    peek: !faceUp && was ? !!was.peek : false,   // 裏向きのまま自分だけ見ている
  };
}
function toHand(id) { takeOut(id); state.hand.push(id); }
function toDeckTop(id) { takeOut(id); state.deck.unshift(id); }

// ---------- ゲーム ----------
// デッキの行 → [{ n: 枚数, name, img, cost, civ }]（枚数ぶん展開はしない）
function parseRows(text) {
  const rows = [];
  for (let line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    // 表計算ソフトからの貼り付け（タブ区切り）：数字の列＝枚数、URLの列＝画像、それ以外＝カード名
    if (line.includes("\t")) {
      const cols = line.split("\t").map(s => s.trim()).filter(Boolean);
      const n = cols.find(c => /^\d+$/.test(c)), urls = cols.filter(c => /^https?:\/\//.test(c) && c.length <= 500);
      const img = urls[0] || "", img2 = urls[1] || "";   // URLが2つあれば2つ目は裏面の画像
      const name = cols.filter(c => c !== n && !urls.includes(c)).join(" ");
      if (name || img) rows.push({ n: n ? +n : 1, name: name.slice(0, 40), img, img2, cost: "", civ: "" });
      continue;
    }
    line = line.trim();
    let count = 1;
    const m = line.match(/^(\d+)\s*[x×]?\s+(.+)$/) || line.match(/^(.+?)\s*[x×]\s*(\d+)$/);
    if (m) { if (/^\d+$/.test(m[1])) { count = +m[1]; line = m[2]; } else { line = m[1]; count = +m[2]; } }
    // 行末の画像URL（任意）を先に取り出す。URLの中にも「/」があるため
    // 「… / 表の画像URL / 裏面の画像URL」のように2つあれば、2つ目は裏面
    const urls = [];
    for (let k = 0; k < 2; k++) {
      const u = line.match(/(?:^|\s|\/)\s*(https?:\/\/\S+)\s*$/);
      if (!u || u[1].length > 500) break;
      urls.unshift(u[1]); line = line.slice(0, u.index + u[0].indexOf(u[1])).replace(/[\s\/]+$/, "");
    }
    const img = urls[0] || "", img2 = urls[1] || "";
    // 行の頭の「[横向き]」（以前の「[D2]」）は横向きの印（バトルゾーンで横向きに置く）
    const d2m = line.match(/^[\[【]\s*(?:D2|横向き)\s*[\]】]\s*/i); if (d2m) line = line.slice(d2m[0].length);
    const [name = "", cost, civ] = line.split("/").map(s => s.trim());
    if (!name && !img) continue;   // 「枚数 画像URL」だけでもOK
    rows.push({ n: count, name: name.slice(0, 40), cost: (cost || "").slice(0, 3), civ: civ || "", img, img2, d2: !!d2m });
  }
  return rows;
}
function parseDeck(text) {
  const list = [];
  for (const r of parseRows(text)) for (let i = 0; i < Math.min(r.n, 60); i++) list.push({ name: r.name, cost: r.cost, civ: r.civ, img: r.img, img2: r.img2 || "", ...(r.d2 ? { d2: true } : {}) });
  return list.slice(0, 120);
}
// 行 → テキスト（保存用。読み込みは parseRows）
function rowsToText(rows) {
  return rows.filter(r => r.n > 0 && (r.name || r.img)).map(r => {
    const name = (r.name || "").replace(/\//g, "／");
    const extra = r.cost || r.civ ? ` / ${r.cost || ""} / ${r.civ || ""}` : "";
    const imgs = r.img ? r.img + (r.img2 ? " / " + r.img2 : "") : "";
    return [r.n, (r.d2 ? "[横向き] " : "") + (name ? name + extra + (imgs ? (extra ? " / " : " / / / ") + imgs : "") : imgs)].join(" ");
  }).join("\n");
}
// デッキのテキストを「メイン」と「超次元」に分ける（「## 超次元ゾーン」の行から下が超次元）
const HYPER_MARK = "## 超次元ゾーン", GR_MARK = "## GRゾーン", KINDAN_MARK = "## 禁断";
function splitSections(text) {
  const sec = { main: [], hyper: [], gr: [], kindan: [] }; let cur = sec.main;
  for (const line of String(text || "").split("\n")) {
    if (/^#+\s*超次元/.test(line.trim())) { cur = sec.hyper; continue; }
    if (/^#+\s*GR/i.test(line.trim())) { cur = sec.gr; continue; }
    if (/^#+\s*禁断/.test(line.trim())) { cur = sec.kindan; continue; }
    cur.push(line);
  }
  return { main: sec.main.join("\n"), hyper: sec.hyper.join("\n"), gr: sec.gr.join("\n"), kindan: sec.kindan.join("\n") };
}
function startGame(text) {
  const sec = splitSections(text);
  const list = parseDeck(sec.main), hyperList = parseDeck(sec.hyper).slice(0, 20), grList = parseDeck(sec.gr).slice(0, 30), kindanList = parseDeck(sec.kindan).slice(0, 10);
  if (!list.length) { alert("デッキが空です"); return; }
  try { localStorage.setItem("cardgame:deck", text); } catch (e) {}
  state = emptyState();
  // 超次元のカードは山札に混ぜず、表向きで超次元ゾーンに置いておく
  for (const c of hyperList) { const id = newId(); state.cards[id] = c; toTable(id, 0.97, 0.5, "hyper"); }
  for (const c of list) { const id = newId(); state.cards[id] = c; state.deck.push(id); }
  shuffle(state.deck);
  // GRのカードは山札とは別にシャッフルしてGRゾーンへ
  for (const c of grList) { const id = newId(); state.cards[id] = { ...c, gr: true }; state.gr.push(id); }
  shuffle(state.gr);
  // 禁断のカード（ドルマゲドンX・ゼーロなど）は山札に混ぜず、表向きでバトルゾーンの右寄りに並べておく
  const k1 = 0.94, kStep = kindanList.length > 1 ? Math.min(0.09, 0.5 / (kindanList.length - 1)) : 0;
  kindanList.forEach((c, i) => {
    const id = newId(); state.cards[id] = c;
    toTable(id, k1 - (kindanList.length - 1 - i) * kStep, 0.17);
    state.table[id].faceUp = true;
  });
  for (let i = 0; i < 5 && state.deck.length; i++) toTable(state.deck[0], 0.1, 0.52, "shield");
  for (let i = 0; i < 5 && state.deck.length; i++) toHand(state.deck[0]);
  selected = null; save(); render();
}

// ---------- 同期（Supabase） ----------
function publicBoard() {
  return {
    name: session.name, deck: state.deck.length, gr: state.gr.length, grOn: state.gr.length > 0 || hasGr(), hand: state.hand.length, back: mySleeve() || null,
    handIds: [...state.hand],   // 手札の並び（中身は送らない）。相手が手札のカードを選べるように
    points: [...points],   // 選択している相手のカード
    rps,                   // じゃんけん { n: 回数, hand: "g"|"c"|"p"|null }
    // 山札を見ている最中なら枚数を伝える。「相手にも見せる」ときだけカードの中身も送る
    peek: peek ? { n: peekList().length, from: peek.from || "top", cards: peek.reveal ? peekList().map(id => state.cards[id]) : null } : null,
    table: Object.entries(state.table).map(([id, t]) => {
      const pub = { id, x: t.x, y: t.y, z: t.z, zone: t.zone || null, slot: t.slot || null, bslot: t.bslot || null, tapped: t.tapped, faceUp: t.faceUp, side: t.side || 0, gr: !!state.cards[id].gr };   // gr: 裏面をGR用にする
      return t.faceUp ? { ...pub, ...state.cards[id] } : pub;   // 裏向きのカードは名前を送らない
    }),
  };
}
// 送信は1件ずつ順番に行う。同時に送ると古い盤面が後から届いて上書きされることがあるため
let publishing = false, dirty = false;
function schedulePublish() {
  if (!sb || session.spectator) return;
  dirty = true;
  clearTimeout(publishTimer);
  publishTimer = setTimeout(flushPublish, 120);
}
async function flushPublish() {
  if (publishing) return;   // 送信中なら、終わったあとに最新の盤面をもう一度送る
  publishing = true;
  try {
    while (dirty) {
      dirty = false;
      const { error } = await sb.from(CFG.table).upsert({ room: session.room, seat: session.seat, board: publicBoard(), updated_at: new Date().toISOString() });
      if (watchers) sendHand();
      if (error) { console.error(error); toast("同期に失敗しました"); }
    }
  } finally { publishing = false; }
}
function connect() {
  sb = db();
  const other = 3 - session.seat;
  const fetchOpp = async () => {
    const { data } = await sb.from(CFG.table).select("board").eq("room", session.room).eq("seat", other).maybeSingle();
    if (data && data.board.table) { opp = data.board; render(); }
  };
  channel = sb.channel("cardgame:" + session.room, { config: { presence: { key: String(session.seat) } } })
    .on("postgres_changes", { event: "*", schema: "public", table: CFG.table, filter: `room=eq.${session.room}` }, p => {
      if (p.new && p.new.seat === other && p.new.board.table) { opp = p.new.board; prunePoints(); render(); }
    })
    .on("presence", { event: "sync" }, () => {
      const ps = channel.presenceState();
      const was = watchers;
      oppOnline = !!ps[String(other)]; watchers = Object.keys(ps).filter(k => k.startsWith("w")).length; renderStatus();
      if (watchers > was) sendHand();   // 観戦の人が来たら手札を送る
    })
    .on("presence", { event: "join" }, ({ key }) => { if (key === String(other)) { schedulePublish(); fetchOpp(); } })
    .subscribe(status => {
      if (status === "SUBSCRIBED") { channel.track({ name: session.name }); schedulePublish(); fetchOpp(); }
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("リアルタイム接続に失敗しました");
    });
  // 手札の中身は観戦の人だけが入る別のチャンネルで送る（DBにも相手の画面にも送らない）
  handCh = sb.channel(`cardgame:${session.room}:hands`)
    .on("broadcast", { event: "need" }, () => sendHand())
    .subscribe();
}
let handCh = null;
function sendHand() {
  if (!handCh || session.spectator || !session.seat) return;
  handCh.send({ type: "broadcast", event: "hand", payload: { seat: session.seat, cards: state.hand.map(id => state.cards[id]) } });
}
function renderStatus() {
  if (session.spectator) {
    const n = s => boards[s] ? `${boards[s].name || "プレイヤー" + s}${online[s] ? "" : "（離席中）"}` : "まだいません";
    $("#oppDot").classList.toggle("on", online[1] && online[2]);
    $("#oppStatus").textContent = `P1: ${n(1)} ／ P2: ${n(2)}` + (watchers > 1 ? ` ／ 観戦 ${watchers}人` : "");
    return;
  }
  $("#oppDot").classList.toggle("on", oppOnline);
  $("#oppStatus").textContent = (oppOnline ? `${opp?.name || "相手"} 接続中` : "相手を待っています") + (watchers ? ` ／ 観戦 ${watchers}人` : "");
}

// ---------- 描画 ----------
function cardEl(c, faceVisible) {
  const el = document.createElement("div");
  el.className = "card" + (faceVisible ? (c.d2 ? " d2" : "") : " back" + (c.gr ? " gr-back" : ""));
  if (faceVisible) {
    el.innerHTML = `<div class="civ" style="background:${CIV[c.civ] || "#999"}"></div><div class="name"></div>${c.cost ? `<div class="cost"></div>` : ""}`;
    el.querySelector(".name").textContent = c.name || "（画像なし）";
    if (c.cost) el.querySelector(".cost").textContent = c.cost;
    const src = shownImg(c);
    if (src) {
      const img = document.createElement("img");
      img.src = src; img.alt = c.name || "カード"; img.draggable = false; img.referrerPolicy = "no-referrer";
      img.onerror = () => { img.remove(); el.classList.remove("has-img"); };   // 読めなければ文字表示に戻す
      el.classList.add("has-img"); el.appendChild(img);
      el.addEventListener("pointerenter", ev => showPreview(c, ev));
      el.addEventListener("pointerleave", hidePreview);
    }
  }
  return el;
}
const validImg = u => typeof u === "string" && /^https?:\/\/\S+$/.test(u) && u.length <= 500;
// 両面カード（裏面の画像があるカード）は side=1 のとき裏面の画像を出す
const isTwoSided = c => validImg(c?.img2);
function shownImg(c) { return c.side && isTwoSided(c) ? c.img2 : (validImg(c.img) ? c.img : null); }
// カードにマウスを乗せたとき、画像を大きく表示する（カーソルが右半分なら左側に表示）
function showPreview(c, ev) {
  if (draggingId) return;
  const p = $("#preview"); p.innerHTML = "";
  const img = document.createElement("img"); img.src = shownImg(c); img.alt = c.name || "カード"; img.referrerPolicy = "no-referrer";
  p.classList.toggle("d2", !!c.d2);   // D2フィールドは横向きで大きく出す
  p.classList.toggle("on-left", !!(ev && ev.clientX > innerWidth * 0.52));
  p.appendChild(img); p.style.display = "block";
}
function hidePreview() { $("#preview").style.display = "none"; }
function place(el, x, y, half) {
  el.style.left = x * half.clientWidth + "px";
  el.style.top = y * half.clientHeight + "px";
}
function guides(half, mirror, cards, showGr) {
  for (const { key, name, r: [x0, y0, x1, y1], outside } of GUIDES) {
    if (key === "gr" && !showGr) continue;   // GRを使わないデッキでは枠を出さない
    const g = document.createElement("div"); g.className = "guide" + (outside ? " outside" : ""); g.dataset.key = key;
    const inZone = cards.filter(c => c.zone === key), n = inZone.length;
    const label = document.createElement("span"); label.className = "guide-name"; label.textContent = name;
    g.appendChild(label);
    if (key === "shield" || SNAP.includes(key)) {
      const cnt = document.createElement("span"); cnt.className = "guide-count";
      if (key === "shield") {
        const stacks = new Set(inZone.map(c => c.slot || c.id)).size;   // 重ねたシールドは1つと数える
        cnt.textContent = stacks === n ? `${n}つ` : `${stacks}つ・${n}枚`;
      } else cnt.textContent = `${n}枚`;
      g.appendChild(cnt);
    }
    const [a, b, c, d] = mirror ? [1 - x1, 1 - y1, 1 - x0, 1 - y0] : [x0, y0, x1, y1];
    Object.assign(g.style, { left: a * 100 + "%", top: b * 100 + "%", width: (c - a) * 100 + "%", height: (d - b) * 100 + "%" });
    half.appendChild(g);
  }
}
// 吸いついたカードの並べ方。cards: [{id, zone, z, x, y}] → id ごとの {x, y, zi}
function layout(cards, half) {
  const W = half.clientWidth || 1, H = half.clientHeight || 1;
  const cs = getComputedStyle(half);
  const cw = parseFloat(cs.getPropertyValue("--cw")) || 60, ch = parseFloat(cs.getPropertyValue("--ch")) || 84;
  const pos = {};
  // バトルゾーン（自由に置いたカード）は、シールド・マナ・墓地・枠の名前より後ろに描く
  // バトルゾーンのカードはそれぞれ自分の位置に置く（重ねたカードも1枚ずつ独立。後から置いたものが上）
  cards.filter(c => !SNAP.includes(c.zone)).sort((a, b) => a.z - b.z).forEach((c, i) => pos[c.id] = { x: c.x, y: c.y, zi: 1 + i });
  for (const key of SNAP) {
    const r = GUIDES.find(g => g.key === key).r;
    const list = cards.filter(c => c.zone === key).sort((a, b) => a.z - b.z);
    const cy = Math.max((r[1] + r[3]) / 2, r[3] - (ch / 2 + 3) / H);   // 枠の名前に重ならないよう下寄せ
    const left = r[0] * W + 10 + cw / 2, avail = (r[2] - r[0]) * W - 20 - cw;
    if (key === "temp") {
      // 大きいカードを上から順に並べる。入りきらなければ重ねる
      const bh = cw * BIG * 1.4, top = r[1] * H + 22, zoneH = (r[3] - r[1]) * H - 30;
      const step = list.length > 1 ? Math.min(bh + 8, (zoneH - bh) / (list.length - 1)) : 0;
      list.forEach((c, i) => pos[c.id] = { x: (r[0] + r[2]) / 2, y: (top + bh / 2 + i * step) / H, zi: 2500 + i });
      continue;
    }
    if (key === "shield") {
      // 同じ slot のカードは1つの山として、少しずらして重ねる
      const stacks = [];
      for (const c of list) { const k = c.slot || c.id; let s = stacks.find(s => s.k === k); if (!s) stacks.push(s = { k, cards: [] }); s.cards.push(c); }
      const step = stacks.length > 1 ? Math.min(cw + 16, avail / (stacks.length - 1)) : 0;   // 重ねても間隔は変えない
      stacks.forEach((s, i) => s.cards.forEach((c, j) => {
        pos[c.id] = { x: (left + i * step) / W, y: cy - (j * ch * 0.1) / H, zi: 2000 + i * 10 + j };   // 上のカードほど少し上に
      }));
      continue;
    }
    const want = key === "shield" ? cw + 12 : cw * 0.5;   // マナは半分重ねる
    const step = list.length > 1 ? Math.min(want, avail / (list.length - 1)) : 0;
    list.forEach((c, i) => {
      if (PILES.includes(key)) pos[c.id] = { x: (r[0] + r[2]) / 2, y: cy, zi: 2000 + i };   // 墓地・超次元は1つの山に重ねる
      // マナは先に置いたカードを上にして、後のカードの右半分（文明・名前の側）が見えるようにする
      else pos[c.id] = { x: (left + i * step) / W, y: cy, zi: key === "mana" ? 1900 - i : 2000 + i };
    });
  }
  return pos;
}
function pileEl(count, label, gr = false, faceCard = null) {
  const p = document.createElement("div"); p.className = "pile";
  // 表向きにした山札の上はカードの面を出す
  const back = faceCard ? cardEl(faceCard, true) : cardEl({ gr }, false);
  if (!count) back.style.opacity = ".2";
  p.appendChild(back);
  const n = document.createElement("div"); n.className = "count"; n.textContent = count; p.appendChild(n);
  const l = document.createElement("div"); l.className = "pile-label"; l.textContent = label; p.appendChild(l);
  return p;
}
// 送られてきた盤面（相手・観戦）を片側に描く。mirror: 向かい側から見る（上下左右を反転）。interactive: 相手のカードを選べる
function drawBoardHalf(half, b, mirror, interactive) {
  guides(half, mirror, b?.table || [], !!b?.grOn);
  if (!b) return;
  const at = (x, y) => mirror ? [1 - x, 1 - y] : [x, y], who = interactive ? "相手の" : "";
  const od = pileEl(b.deck, who + "山札"); if (mirror) od.classList.add("opp-pile"); place(od, ...at(DECK_POS.x, DECK_POS.y), half); half.appendChild(od);
  if (b.grOn) { const og = pileEl(b.gr, who + "GR", true); if (mirror) og.classList.add("opp-pile"); place(og, ...at(GR_POS.x, GR_POS.y), half); half.appendChild(og); }
  const pos = layout(b.table, half), counts = stackCounts(b.table);
  for (const t of b.table) {
    const el = cardEl(t, t.faceUp); if (t.tapped) el.classList.add("tapped");
    addStackBadge(el, counts[t.id]);
    // 向かい側のカードは上下逆にする。ただしマナは持ち主が逆さに置いているので、こちらからは正しい向きに見える
    // 一時置き場のカードは読めるよう、大きく正しい向きで出す
    if (t.zone === "temp") el.classList.add("big");
    else if (mirror) el.classList.add(t.zone === "mana" ? "opp-mana" : "opp-card");
    else if (t.zone === "mana") el.classList.add("mana");
    if (t.faceUp && !t.zone) el.classList.add("bz");
    const p = pos[t.id];
    el.style.zIndex = p.zi; place(el, ...at(p.x, p.y), half); half.appendChild(el);
    if (!interactive) continue;
    if (!PILES.includes(t.zone)) el.dataset.oid = t.id;
    if (PILES.includes(t.zone)) { el.style.cursor = "pointer"; el.addEventListener("click", () => openGrave("opp", t.zone)); }
    else {
      // 相手のカードは押すと選択／解除（相手の画面でも分かるように送る）
      if (points.has(t.id)) el.classList.add("pointed-by-me");
      el.style.cursor = "pointer";
      el.addEventListener("pointerdown", e => { if (e.button !== 0) return; e.stopPropagation(); togglePoint(t.id); });
    }
  }
}
// 表示モード: "fit"（画面の高さに収めて全体を一望） / "large"（横幅いっぱいに大きく表示）
let viewMode = "fit";
try { const vm = localStorage.getItem("cardgame:viewMode"); if (vm === "fit" || vm === "large") viewMode = vm; } catch (e) {}
function syncViewModeUi() {
  document.querySelectorAll("#viewModeSeg [data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === viewMode));
}
document.querySelectorAll("#viewModeSeg [data-view]").forEach(b => b.onclick = () => {
  viewMode = b.dataset.view;
  try { localStorage.setItem("cardgame:viewMode", viewMode); } catch (e) {}
  syncViewModeUi(); render();
});
syncViewModeUi();

function syncDockSpace() {
  const tray = $("#handTray");
  const floating = tray?.classList.contains("floating");
  const h = !tray || floating ? 0 : Math.ceil(tray.offsetHeight || 0);
  document.documentElement.style.setProperty("--dock-h", h + "px");
  return h;
}

function render() {
  hidePreview();   // 描き直すとカードが入れ替わるので拡大表示は一度消す
  const dockH = syncDockSpace();
  const root = document.documentElement;
  const vw = root.clientWidth;
  const sidePad = vw <= 760 ? 8 : 20;
  const stageW = Math.min(vw - sidePad, 1700);
  // 左右のはみ出しゾーン（一時置き場・超次元/GR: 計 +34.4%）まで含めて画面幅にぴったり収める
  const maxBoardW = stageW / 1.344;
  const cwByW = maxBoardW / 12.2;
  const headerH = document.querySelector(".app-header")?.offsetHeight || 46;
  const oppVisible = !$("#oppHalf").classList.contains("hidden");
  const oppTrayH = !$("#oppTray").classList.contains("hidden") ? ($("#oppTray").offsetHeight || 48) + 6 : 0;
  const availH = Math.max(220, innerHeight - headerH - oppTrayH - dockH - 20);
  const halves = oppVisible ? 2 : 1;
  const cwByH = ((availH / halves) / 3.68) / 1.4;
  const cw = Math.round(clamp(viewMode === "fit" ? Math.min(cwByW, cwByH) : cwByW, 22, 92));
  const boardW = Math.round(Math.min(maxBoardW, Math.max(cw * 12.2, cw * 17)));
  root.style.setProperty("--cw", cw + "px");
  root.style.setProperty("--cw-board", cw + "px");
  root.style.setProperty("--ch", Math.round(cw * 1.4) + "px");
  root.style.setProperty("--board-w", boardW + "px");
  // スリーブ（裏面）画像：自分のカードは自分の画像、相手のカードは相手の画像
  const sleeve = mySleeve();
  setBack(document.body, sleeve);
  $("#sleeveDot")?.classList.toggle("hidden", !sleeve);
  setBack($("#oppHalf"), opp?.back); setBack($("#oppTray"), opp?.back);
  if (session.spectator) { renderSpectator(); syncDockSpace(); return; }

  // 自分の場
  const me = $("#myHalf"); me.innerHTML = "";
  const mine = Object.entries(state.table).map(([id, t]) => ({ id, ...t }));
  const myGrOn = state.gr.length > 0 || hasGr();
  guides(me, false, mine, myGrOn);
  const myPos = layout(mine, me); lastMyPos = myPos;
  for (const id of [...tableSel]) if (!state.table[id]) tableSel.delete(id);
  const deck = pileEl(state.deck.length, "山札"); deck.id = "myDeck";
  deck.title = "ダブルクリックで1枚引く / 右クリック・長押しでメニュー / ドラッグで山札の上・下に置く";
  place(deck, DECK_POS.x, DECK_POS.y, me); me.appendChild(deck);
  bindDrag(deck, "deck");
  if (myGrOn) {
    const gr = pileEl(state.gr.length, "GR", true); gr.id = "myGr";
    gr.title = "クリックでGR召喚 / 右クリック・長押しでメニュー";
    place(gr, GR_POS.x, GR_POS.y, me); me.appendChild(gr);
    bindDrag(gr, "gr");
  }
  const myCounts = stackCounts(mine);
  for (const [id, t] of Object.entries(state.table)) {
    const el = cardEl({ ...state.cards[id], side: t.side }, t.faceUp || t.peek);
    addStackBadge(el, myCounts[id]);
    if (!t.faceUp && t.peek) el.classList.add("self-peek");   // 自分だけ見ている（相手には裏向き）
    if (t.zone === "temp") el.classList.add("big");
    el.classList.add("mine"); if (t.tapped) el.classList.add("tapped"); if (id === selected) el.classList.add("selected");
    if (tableSel.has(id)) el.classList.add("multi-sel");
    if (opp?.points?.includes(id)) el.classList.add("pointed-by-opp");   // 相手がこのカードを選択している
    if (t.zone === "mana") el.classList.add("mana");
    if (t.faceUp && !t.zone) el.classList.add("bz");   // D2フィールドはバトルゾーンで横向きに置く
    if (id === draggingId) el.style.visibility = "hidden";
    const p = myPos[id];
    el.style.zIndex = p.zi; el.dataset.id = id; place(el, p.x, p.y, me); me.appendChild(el);
    bindDrag(el, "table", id);
  }

  // 自分の手札
  const hand = $("#hand"); hand.innerHTML = "";
  for (const id of state.hand) {
    const el = cardEl(state.cards[id], true); el.classList.add("mine"); el.dataset.id = id;
    if (id === draggingId) el.style.visibility = "hidden";
    if (handPicks.has(id)) el.classList.add("selected");
    if (opp?.points?.includes(id)) el.classList.add("pointed-by-opp");   // 相手が手札のこのカードを選んでいる
    hand.appendChild(el); bindDrag(el, "hand", id);
  }
  $("#handLabel").textContent = `自分の手札（${state.hand.length}枚）`;
  $("#btnPickHand").textContent = state.hand.length && state.hand.every(i => handPicks.has(i)) ? "選択を外す" : "全部選ぶ";
  const qDeck = $("#quickDeckCount"), qDraw = $("#btnQuickDraw"), bUntap = $("#btnUntapAll");
  if (qDeck) qDeck.textContent = state.deck.length;
  if (qDraw) qDraw.disabled = !state.deck.length;
  if (bUntap) {
    const tappedN = Object.values(state.table).filter(t => t.tapped).length;
    bUntap.disabled = !tappedN;
    bUntap.textContent = tappedN ? `全アンタップ (${tappedN})` : "全アンタップ";
  }
  renderHandActions();
  if (typeof fitHand === "function") fitHand();   // 手札の枚数が変わったらカードの大きさを合わせ直す

  // 相手の場（上下左右を反転して表示）
  const oh = $("#oppHalf"); oh.innerHTML = "";
  drawBoardHalf(oh, opp, true, true);
  const ohand = $("#oppHand"); ohand.innerHTML = "";
  if (opp) {
    for (let i = 0; i < opp.hand; i++) {
      const c = cardEl({}, false); c.classList.add("upside-down");
      const hid = opp.handIds?.[i];
      if (hid) {   // 相手の手札も押すと選択（中身は見えないまま）
        c.dataset.oid = hid;
        if (points.has(hid)) c.classList.add("pointed-by-me");
        c.style.cursor = "pointer";
        c.addEventListener("pointerdown", e => { if (e.button !== 0) return; e.stopPropagation(); togglePoint(hid); });
      }
      ohand.appendChild(c);
    }
    $("#oppLabel").textContent = `${opp.name || "相手"}の手札（${opp.hand}枚）`;
    const pk = opp.peek;
    $("#oppPeek").classList.toggle("hidden", !pk);
    if (pk) {
      $("#oppPeekText").textContent = `${opp.name || "相手"}さんが${pk.from === "all" ? `山札を全部（${pk.n}枚）` : `山札の${pk.from === "bottom" ? "下" : "上"}から${pk.n}枚を`}見ています${pk.cards ? "（公開中）" : ""}`;
      const box = $("#oppPeekCards"); box.innerHTML = "";
      for (const c of pk.cards || []) box.appendChild(cardEl(c, true));
    }
  } else {
    $("#oppLabel").textContent = "相手はまだ入室していません";
  }
  renderStatus();
  renderPointBar();
  renderSelBar();
  updateUndoUi();
  syncDockSpace();
  if (session.room) { checkRpsIncoming(); renderRps(); }
  positionToolbar();
  if (graveView) renderGrave();
}
addEventListener("resize", render);

// ---------- ドラッグ / クリック ----------
function bindDrag(el, kind, id) {
  if (kind === "deck") el.addEventListener("contextmenu", e => { e.preventDefault(); openDeckMenu(e.clientX, e.clientY); });
  if (kind === "gr") el.addEventListener("contextmenu", e => { e.preventDefault(); openGrMenu(e.clientX, e.clientY); });
  if (kind === "table") el.addEventListener("contextmenu", e => { e.preventDefault(); e.stopPropagation(); openCardMenu(id); });
  if (kind === "hand") el.addEventListener("contextmenu", e => { e.preventDefault(); e.stopPropagation(); openHandMenu(id, e.clientX, e.clientY); });
  el.addEventListener("pointerdown", e => {
    if (e.button !== 0) { e.stopPropagation(); return; }   // 右クリックは contextmenu で扱う（選択が外れて描き直されないように）
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY;
    let ghost = null, longPressed = false;
    // スマホ用：長押しで右クリックと同じメニューを出す（山札は山札のメニュー、場のカードはタップ／裏返す）
    const lp = ["deck", "gr", "table", "hand"].includes(kind) ? setTimeout(() => {
      if (ghost) return;
      longPressed = true;
      if (kind === "deck") openDeckMenu(sx, sy); else if (kind === "gr") openGrMenu(sx, sy);
      else if (kind === "hand") openHandMenu(id, sx, sy); else openCardMenu(id);
    }, 550) : null;
    const dragId = kind === "deck" ? state.deck[0] : kind === "gr" ? state.gr[0] : id;
    const group = kind === "table" && tableSel.has(id) && tableSel.size > 1;
    const onMove = ev => {
      if (!ghost) {
        if (longPressed || Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5 || !dragId) return;
        clearTimeout(lp);
        ghost = kind === "deck" || kind === "gr" ? cardEl({ gr: kind === "gr" }, false) : el.cloneNode(true);
        ghost.classList.add("dragging"); ghost.classList.remove("selected", "tapped", "multi-sel");
        if (group) {   // 選んだカードをまとめて動かす
          ghost.dataset.count = `${tableSel.size}枚`; ghost.classList.remove("pointed-by-opp", "self-peek");
          for (const i of tableSel) { const e2 = document.querySelector(`#myHalf .card[data-id="${i}"]`); if (e2) e2.style.visibility = "hidden"; }
        }
        document.body.appendChild(ghost);
        draggingId = dragId; hideToolbar(); hidePreview();
        if (kind === "grave") $("#graveModal").classList.add("see-through");   // 下の盤面が見えるようにする
        if (kind !== "deck" && kind !== "gr") el.style.visibility = "hidden";
      }
      ghost.style.left = ev.clientX + "px"; ghost.style.top = ev.clientY + "px";
      highlightDrop(ev.clientX, ev.clientY);
    };
    const onUp = ev => {
      removeEventListener("pointermove", onMove); removeEventListener("pointerup", onUp);
      highlightDrop(-1, -1); clearTimeout(lp);
      $("#graveModal").classList.remove("see-through");
      if (longPressed) return;
      if (!ghost) { onClick(kind, id, ev); return; }
      ghost.remove(); draggingId = null;
      if (group) dropGroup(dragId, ev.clientX, ev.clientY); else drop(dragId, kind, ev.clientX, ev.clientY);
    };
    addEventListener("pointermove", onMove); addEventListener("pointerup", onUp);
  });
}
const inside = (el, x, y) => { const r = el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
function dropTarget(x, y) {
  const deck = $("#myDeck"), gr = $("#myGr");
  if (deck && inside(deck, x, y)) return "deck";
  if (gr && inside(gr, x, y)) return "gr";
  if (inside($("#handTray"), x, y)) return "hand";
  if (inside($("#myHalf"), x, y)) return "table";
  // 盤面の外にはみ出した枠（超次元・一時置き場）
  for (const g of document.querySelectorAll("#myHalf .guide.outside")) if (inside(g, x, y)) return "table";
  return null;
}
// 指の下にあるカード（ドラッグ中のカード以外）で、同じ置き場のもの。そこに落とすと重ねる
// zone: "shield" ならシールド、null ならバトルゾーン（自由に置いたカード）
function cardUnder(x, y, exceptId, zone) {
  for (const el of document.elementsFromPoint(x, y)) {
    const id = el.closest?.("#myHalf .card")?.dataset.id;
    const t = id && state.table[id];
    if (t && id !== exceptId && (t.zone || null) === zone) return id;
  }
  return null;
}
const shieldUnder = (x, y, exceptId) => cardUnder(x, y, exceptId, "shield");
// 山札の上半分に落とすと山札の上へ、下半分なら山札の下へ
// 山札（GR）の下 1/3 に落としたときだけ「下へ」、それ以外は「上へ」（上に戻すことの方が多いため）
function deckSide(y, sel = "#myDeck") { const r = $(sel).getBoundingClientRect(); return y > r.top + r.height * 0.67 ? "bottom" : "top"; }
function highlightDrop(x, y) {
  const t = dropTarget(x, y);
  $("#handTray").classList.toggle("drop", t === "hand");
  for (const [sel, key] of [["#myDeck", "deck"], ["#myGr", "gr"]]) {
    const el = $(sel); if (!el) continue;
    el.classList.toggle("drop", t === key);
    el.classList.toggle("drop-top", t === key && deckSide(y, sel) === "top");
    el.classList.toggle("drop-bottom", t === key && deckSide(y, sel) === "bottom");
  }
  let zone = null;
  if (t === "table") { const r = $("#myHalf").getBoundingClientRect(); zone = zoneAt((x - r.left) / r.width, (y - r.top) / r.height); }
  document.querySelectorAll("#myHalf .guide").forEach(g => g.classList.toggle("hot", g.dataset.key === zone));
  const base = t === "table" && (zone === "shield" || !zone) ? cardUnder(x, y, draggingId, zone) : null;
  document.querySelectorAll("#myHalf .card.stack-target").forEach(c => c.classList.remove("stack-target"));
  document.querySelectorAll("#myHalf .card.stack-under").forEach(c => c.classList.remove("stack-under"));
  if (base) document.querySelector(`#myHalf .card[data-id="${base}"]`)?.classList.add("stack-target", ...(stackUnder(base, y) ? ["stack-under"] : []));
}
function drop(id, from, x, y) {
  const t = dropTarget(x, y);
  if (!t || (t === from && t !== "table")) { render(); return; }
  update(() => {
    if (t === "deck") { if (deckSide(y) === "bottom") toDeckBottom(id); else toDeckTop(id); }
    else if (t === "gr") { takeOut(id); if (deckSide(y, "#myGr") === "bottom") state.gr.push(id); else state.gr.unshift(id); }
    else if (t === "hand") toHand(id);
    else {
      const r = $("#myHalf").getBoundingClientRect(), nx = (x - r.left) / r.width, ny = (y - r.top) / r.height;
      const zone = zoneAt(nx, ny), base = zone === "shield" || !zone ? cardUnder(x, y, id, zone) : null;
      const under = base && stackUnder(base, y);
      // 下に重ねるときは、その山のいちばん下のカードよりさらに下（z を小さく）にする
      // 重ねる先の山の持ち主。動かすカード自身が持ち主なら、残りのうち一番下のカード
      const rootOf = (b, key) => {
        const r = state.table[b][key] || b; if (r !== id) return r;
        const rest = stackOf(b).filter(i => i !== id); return rest.reduce((a, c) => state.table[a].z <= state.table[c].z ? a : c);
      };
      const putUnder = members => { const minZ = Math.min(...members.filter(i => i !== id).map(i => state.table[i].z)); state.table[id].z = minZ - 0.01; };
      if (zone === "shield") {
        const members = base ? stackOf(base) : [];
        toTable(id, nx, ny, zone, base ? rootOf(base, "slot") : null);
        if (under) putUnder(members);
      } else if (base) {
        // バトルゾーンでカードの上に落としたら、その山の一番上の真上（少し上）にぴったり置く。
        // 下 1/3 に落としたら、山の一番下のさらに下（少し下）に置く。置いたあとも1枚ずつ別々に動く
        const members = stackOf(base).filter(i => i !== id), root = rootOf(base, "bslot");
        const pick = (cmp) => members.reduce((a, b) => cmp(state.table[a].z, state.table[b].z) ? a : b);
        const ref = under ? pick((a, b) => a <= b) : pick((a, b) => a >= b);
        const p = lastMyPos[ref] || state.table[ref], ch = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ch")) || 84;
        toTable(id, p.x, p.y + (under ? 1 : -1) * (ch * 0.14) / r.height, zone, root);
        if (under) putUnder(members);
      } else toTable(id, nx, ny, zone);
    }
    if (t !== "table" && selected === id) selected = null;
  });
  // 山札・GRに入れたときは、上と下のどちらに入ったかを知らせる
  if (t === "deck" || t === "gr") toast(`${t === "gr" ? "GRゾーン" : "山札"}の${deckSide(y, t === "gr" ? "#myGr" : "#myDeck") === "bottom" ? "下" : "上"}に置きました`);
}
function onClick(kind, id, ev) {
  if (kind === "deck") {
    // 山札はダブルクリックで1枚引く（1回押しただけでは引かない）
    const now = Date.now(), dbl = now - (onClick.lastDeck || 0) < 400;
    onClick.lastDeck = dbl ? 0 : now;
    if (!dbl) return;
    if (!state.deck.length) { toast("山札がありません"); return; }
    update(() => toHand(state.deck[0]));
  } else if (kind === "gr") {
    grSummon();
  } else if (kind === "hand") {
    if (handPicks.has(id)) handPicks.delete(id); else handPicks.add(id);   // 手札は押すと選択（何枚でも）
    render();
  } else if (kind === "grave") {
    if (gravePicks.has(id)) gravePicks.delete(id); else gravePicks.add(id);
    renderGrave();
  } else if (kind === "table") {
    // Ctrl／Shift＋クリックで、まとめて選ぶカードに足す／外す
    if (ev && (ev.ctrlKey || ev.shiftKey || ev.metaKey)) {
      if (tableSel.has(id)) tableSel.delete(id); else tableSel.add(id);
      selected = null; render(); return;
    }
    const zone = state.table[id]?.zone;
    if (PILES.includes(zone)) { openGrave("me", zone); return; }   // 墓地・超次元は押すと一覧を開く
    // バトルゾーンとマナのカードはクリックでタップ／アンタップ
    if (!zone || zone === "mana") { selected = null; toggleTap(id); return; }
    openCardMenu(id);   // シールドはクリックでメニュー
  }
}
// 場のカードの「タップ／裏返す」メニュー（右クリック・長押し）
function openCardMenu(id) {
  if (!state.table[id]) return;
  selected = selected === id ? null : id; render();
}

// ---------- 相手のカードの選択 ----------
const points = new Set();
function togglePoint(id) {
  if (points.has(id)) points.delete(id); else points.add(id);
  selected = null; schedulePublish(); render();
}
function clearPoints() { if (!points.size) return; points.clear(); schedulePublish(); render(); }
// 相手の場からなくなったカードは選択から外す
function prunePoints() {
  const ids = new Set([...(opp?.table || []).filter(t => !PILES.includes(t.zone)).map(t => t.id), ...(opp?.handIds || [])]);
  let changed = false;
  for (const id of [...points]) if (!ids.has(id)) { points.delete(id); changed = true; }
  if (changed) schedulePublish();
}
function renderPointBar() {
  const bar = $("#pointBar"), mine = points.size, theirs = (opp?.points || []).filter(id => state.table[id] || state.hand.includes(id)).length;
  bar.classList.toggle("hidden", !mine && !theirs);
  $("#pointMine").classList.toggle("hidden", !mine);
  $("#pointMineText").textContent = `相手のカードを${mine}枚選択中`;
  $("#pointTheirs").classList.toggle("hidden", !theirs);
  $("#pointTheirs").textContent = `${opp?.name || "相手"}があなたのカードを${theirs}枚選択中`;
  const oppIds = (opp?.table || []).filter(t => !PILES.includes(t.zone)).map(t => t.id);
  const allPointed = oppIds.length > 0 && oppIds.every(i => points.has(i));
  $("#btnPointAll").textContent = allPointed ? "相手の選択を解除" : "相手の場を全部選ぶ";
}
$("#btnClearPoints").onclick = clearPoints;
addEventListener("keydown", e => { if (e.key === "Escape") clearPoints(); });

// ---------- じゃんけん ----------
// それぞれが { n: 何回目, hand } を盤面と一緒に送る。同じ回で2人とも出したら結果を出す
let rps = null, rpsClosedN = -1;
const RPS = { g: "✊", c: "✌️", p: "✋" }, RPS_NAME = { g: "グー", c: "チョキ", p: "パー" };
const BEATS = { g: "c", c: "p", p: "g" };
function openRps(newRound) {
  const o = opp?.rps;
  const done = rps?.hand && o?.n === rps.n && o.hand;   // 前の回が終わっていれば次の回へ
  if (o && (!rps || o.n > rps.n)) rps = { n: o.n, hand: null };     // 相手が先に始めた回に入る
  else if (!rps) rps = { n: 0, hand: null };
  else if (newRound || done) rps = { n: rps.n + 1, hand: null };
  $("#rpsModal").classList.add("open"); schedulePublish(); renderRps();
}
function renderRps() {
  if (!$("#rpsModal").classList.contains("open")) return;
  const o = opp?.rps && rps && opp.rps.n === rps.n ? opp.rps : null;
  const mine = rps?.hand, theirs = o?.hand;
  $("#rpsOppName").textContent = opp?.name || "相手";
  $("#rpsMine").textContent = mine ? RPS[mine] : "？";
  // 相手の手は、自分も出すまで見せない
  $("#rpsOpp").textContent = theirs && mine ? RPS[theirs] : theirs ? "✔" : "…";
  $("#rpsChoices").classList.toggle("hidden", !!mine);
  let result = "";
  if (!mine) result = theirs ? "相手は出しました。あなたも選んでください" : "出す手を選んでください";
  else if (!theirs) result = "相手を待っています…";
  else if (mine === theirs) result = "あいこ！";
  else result = BEATS[mine] === theirs ? "あなたの勝ち！" : "あなたの負け…";
  $("#rpsResult").textContent = result;
  const finished = mine && theirs;
  $("#rpsAgain").classList.toggle("hidden", !finished);
  $("#rpsAgain").textContent = finished && mine === theirs ? "あいこでもう一回" : "もう一回";
}
// 相手がじゃんけんを始めたら、こちらの画面にも自動で出す
let rpsBaseline;   // ページを開いたときに相手の盤面に残っていたじゃんけんの回（これ以前は自動で開かない）
function checkRpsIncoming() {
  if (!opp) return;
  if (rpsBaseline === undefined) { rpsBaseline = opp.rps?.n ?? -1; return; }
  const o = opp.rps;
  if (o && o.n <= rpsBaseline) return;
  if (!o || !o.hand || o.n <= rpsClosedN) return;
  if (!rps || o.n > rps.n) rps = { n: o.n, hand: null };
  if (o.n === rps.n && !$("#rpsModal").classList.contains("open")) { $("#rpsModal").classList.add("open"); schedulePublish(); }
}
document.querySelectorAll("[data-rps]").forEach(b => b.onclick = () => { if (!rps || rps.hand) return; rps.hand = b.dataset.rps; schedulePublish(); renderRps(); });
$("#btnRps").onclick = () => openRps(false);
$("#rpsAgain").onclick = () => openRps(true);
$("#rpsClose").onclick = () => { rpsClosedN = rps?.n ?? -1; $("#rpsModal").classList.remove("open"); };

// ---------- GRゾーン ----------
function hasGr() { try { return /^#+\s*GR/im.test(savedDeck() || ""); } catch (e) { return false; } }
function grSummon() {
  if (!state.gr.length) { toast("GRゾーンにカードがありません"); return; }
  update(() => { const id = state.gr[0]; toTable(id, 0.5 + (Math.random() - 0.5) * 0.5, 0.17); state.table[id].faceUp = true; });
}
const grMenu = $("#grMenu");
function openGrMenu(x, y) {
  hideToolbar(); grMenu.style.display = "flex";
  const r = grMenu.getBoundingClientRect();
  grMenu.style.left = clamp(x, 8, innerWidth - r.width - 8) + "px";
  grMenu.style.top = clamp(y, 8, innerHeight - r.height - 8) + "px";
}
document.addEventListener("pointerdown", e => { if (!grMenu.contains(e.target)) grMenu.style.display = "none"; }, true);
grMenu.querySelectorAll("[data-gr]").forEach(b => b.onclick = () => {
  grMenu.style.display = "none";
  if (!state.gr.length) { toast("GRゾーンにカードがありません"); return; }
  ({ summon: grSummon,
     shuffle: () => { update(() => shuffle(state.gr)); toast("GRゾーンをシャッフルしました"); },
     temp: () => update(() => toTemp(state.gr[0])) })[b.dataset.gr]();
});

// ---------- 手札の選択 ----------
const handPicks = new Set();
function renderHandActions() {
  for (const id of [...handPicks]) if (!state.hand.includes(id)) handPicks.delete(id);
  $("#handActions").classList.toggle("hidden", !handPicks.size);
  if (handPicks.size) $("#handPickName").textContent = handPicks.size === 1 ? `${cardName([...handPicks][0])}を` : `${handPicks.size}枚を`;
}
const HAND_MOVES = {
  temp: id => toTemp(id),
  battle: id => toTable(id, 0.5 + (Math.random() - 0.5) * 0.5, 0.17),
  mana: id => toTable(id, 0.5, 0.83, "mana"),
  grave: id => toTable(id, 0.75, 0.5, "grave"),
  shield: id => toTable(id, 0.3, 0.5, "shield"),
  deckTop: id => toDeckTop(id),
  deckBottom: id => toDeckBottom(id),
};
document.querySelectorAll("#handActions [data-hto]").forEach(b => b.onclick = () => {
  const to = b.dataset.hto, ids = state.hand.filter(id => handPicks.has(id));
  handPicks.clear();
  if (to === "clear" || !ids.length) { render(); return; }
  update(() => {
    if (to === "shuffleBottom") { shuffle(ids); ids.forEach(toDeckBottom); }
    else (to === "deckTop" ? ids.slice().reverse() : ids).forEach(HAND_MOVES[to]);
  });
});

// ---------- まとめて選ぶ（範囲選択） ----------
const tableSel = new Set();
let lastMyPos = {};
const selIds = () => Object.entries(state.table).filter(([i]) => tableSel.has(i)).sort((a, b) => a[1].z - b[1].z).map(([i]) => i);
function renderSelBar() {
  $("#selBar").classList.toggle("hidden", !tableSel.size);
  $("#selCount").textContent = `${tableSel.size}枚を選択中`;
}
const SEL_MOVES = {
  hand: id => toHand(id),
  mana: id => toTable(id, 0.5, 0.83, "mana"),
  grave: id => toTable(id, 0.75, 0.5, "grave"),
  shield: id => toTable(id, 0.3, 0.5, "shield"),
  temp: id => toTemp(id),
  deckTop: id => toDeckTop(id),
  deckBottom: id => toDeckBottom(id),
};
document.querySelectorAll("#selBar [data-sel]").forEach(b => b.onclick = () => {
  const to = b.dataset.sel, ids = selIds();
  if (to === "clear") { tableSel.clear(); render(); return; }
  if (to === "tap" || to === "untap") { update(() => ids.forEach(i => state.table[i].tapped = to === "tap")); return; }
  tableSel.clear();
  update(() => {
    if (to === "shuffleBottom") { shuffle(ids); ids.forEach(toDeckBottom); }
    else (to === "deckTop" ? ids.slice().reverse() : ids).forEach(SEL_MOVES[to]);
  });
});
// 選んだカードをまとめてドラッグしたとき
function dropGroup(dragId, x, y) {
  const t = dropTarget(x, y), ids = selIds();
  if (!t) { render(); return; }
  update(() => {
    if (t === "hand") ids.forEach(toHand);
    else if (t === "deck") { if (deckSide(y) === "bottom") ids.forEach(toDeckBottom); else ids.slice().reverse().forEach(toDeckTop); }
    else if (t === "gr") { ids.forEach(takeOut); if (deckSide(y, "#myGr") === "bottom") state.gr.push(...ids); else state.gr.unshift(...ids); }
    else {
      const r = $("#myHalf").getBoundingClientRect(), nx = (x - r.left) / r.width, ny = (y - r.top) / r.height, zone = zoneAt(nx, ny);
      if (zone) ids.forEach(i => toTable(i, nx, ny, zone));
      else {
        // バトルゾーンへは、並び方を保ったまま同じだけずらす（重ねた山も保つ）
        const p0 = lastMyPos[dragId] || state.table[dragId], dx = nx - p0.x, dy = ny - p0.y;
        const roots = Object.fromEntries(ids.map(i => [i, state.table[i].bslot]));   // 動かす途中で持ち主が変わらないよう先に覚える
        for (const i of ids) {
          const p = lastMyPos[i] || state.table[i], b = roots[i];
          toTable(i, p.x + dx, p.y + dy, null, b && ids.includes(b) ? b : null);
        }
      }
    }
    if (t !== "table") tableSel.clear();
  });
}
// 空いているところをドラッグすると、四角で囲んだカードを選ぶ（自分の場・相手の場・手札・相手の手札）
// area: ドラッグを始められる場所、cards: 選べるカード、pick(ids, add): 選んだときの処理
function rubberSelect(area, cards, pick) {
  area.addEventListener("pointerdown", e => {
    if (e.button !== 0 || e.target.closest(".card, .pile, button, .tray-head, .rz")) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, add = e.ctrlKey || e.shiftKey || e.metaKey;
    const box = document.createElement("div"); box.className = "rubber"; document.body.appendChild(box);
    const rect = ev => ({ l: Math.min(sx, ev.clientX), t: Math.min(sy, ev.clientY), r: Math.max(sx, ev.clientX), b: Math.max(sy, ev.clientY) });
    const onMove = ev => { const q = rect(ev); Object.assign(box.style, { left: q.l + "px", top: q.t + "px", width: q.r - q.l + "px", height: q.b - q.t + "px" }); };
    const onUp = ev => {
      removeEventListener("pointermove", onMove); removeEventListener("pointerup", onUp); box.remove();
      const q = rect(ev), ids = [];
      if (q.r - q.l > 6 || q.b - q.t > 6) {
        for (const el of document.querySelectorAll(cards)) {
          const c = el.getBoundingClientRect();
          if (c.left < q.r && c.right > q.l && c.top < q.b && c.bottom > q.t) ids.push(el.dataset.id || el.dataset.oid);
        }
      }
      pick(ids, add);
    };
    addEventListener("pointermove", onMove); addEventListener("pointerup", onUp);
  });
}
rubberSelect($("#myHalf"), "#myHalf .card[data-id]", (ids, add) => { if (!add) tableSel.clear(); ids.forEach(i => tableSel.add(i)); render(); });
rubberSelect($("#handTray"), "#hand .card[data-id]", (ids, add) => { if (!add) handPicks.clear(); ids.forEach(i => handPicks.add(i)); render(); });
const pickOpp = (ids, add) => { if (!add) points.clear(); ids.forEach(i => points.add(i)); selected = null; schedulePublish(); render(); };
rubberSelect($("#oppHalf"), "#oppHalf .card[data-oid]", pickOpp);
rubberSelect($("#oppTray"), "#oppHand .card[data-oid]", pickOpp);
// 「全部選ぶ」ボタン
$("#btnPickHand").onclick = () => {
  if (state.hand.length && state.hand.every(i => handPicks.has(i))) handPicks.clear(); else state.hand.forEach(i => handPicks.add(i));
  render();
};
$("#btnPointAll").onclick = () => {
  const ids = (opp?.table || []).filter(t => !PILES.includes(t.zone)).map(t => t.id);
  if (ids.length && ids.every(i => points.has(i))) ids.forEach(i => points.delete(i)); else ids.forEach(i => points.add(i));
  schedulePublish(); render();
};
addEventListener("keydown", e => { if (e.key === "Escape" && tableSel.size) { tableSel.clear(); render(); } });

// ---------- 墓地の一覧 ----------
let graveView = null, graveZone = "grave";   // graveView: "me" | "opp"、graveZone: "grave" | "hyper"
const gravePicks = new Set();   // 一覧で選んでいるカード（何枚でも選べる）
function openGrave(side, zone = "grave") { graveView = side; graveZone = zone; gravePicks.clear(); $("#graveModal").classList.add("open"); renderGrave(); }
function closeGrave() { graveView = null; gravePicks.clear(); $("#graveModal").classList.remove("open"); }
// 一覧に出ているカード（上に乗っている＝最後に置いたカードから順）
function graveList() {
  return graveView === "me"
    ? Object.entries(state.table).filter(([, t]) => t.zone === graveZone).sort((a, b) => b[1].z - a[1].z).map(([id, t]) => ({ id, ...state.cards[id], side: t.side, faceUp: true }))
    : (opp?.table || []).filter(t => t.zone === graveZone).sort((a, b) => b.z - a.z);
}
function renderGrave() {
  const mine = graveView === "me", list = graveList();
  for (const id of [...gravePicks]) if (!list.some(c => c.id === id)) gravePicks.delete(id);
  $("#graveTitle").textContent = `${mine ? "自分" : (opp?.name || "相手") + "さん"}の${PILE_NAME[graveZone]}（${list.length}枚）`;
  document.querySelectorAll("#graveActions [data-to]").forEach(b => b.classList.toggle("hidden", b.dataset.to === graveZone));
  $("#graveHint").textContent = list.length ? (mine ? "左が一番上です。押すと選択（何枚でも）、ドラッグで盤面・手札・山札へ動かせます。" : "左が一番上です。") : `${PILE_NAME[graveZone]}にカードはありません。`;
  $("#btnPickAll").classList.toggle("hidden", !mine || !list.length);
  $("#btnPickAll").textContent = list.length && gravePicks.size === list.length ? "選択を外す" : "すべて選ぶ";
  const box = $("#graveList"); box.innerHTML = "";
  for (const c of list) {
    const el = cardEl(c, c.faceUp);
    if (mine) {
      el.classList.add("mine"); el.dataset.id = c.id; if (gravePicks.has(c.id)) el.classList.add("selected");
      bindDrag(el, "grave", c.id);   // 押すと選択、ドラッグで盤面・手札・山札へ直接動かせる
    }
    box.appendChild(el);
  }
  $("#graveActions").classList.toggle("hidden", !mine || !gravePicks.size);
  if (mine && gravePicks.size) $("#gravePickName").textContent = gravePicks.size === 1 ? `${cardName([...gravePicks][0])}を` : `${gravePicks.size}枚を`;
}
const GRAVE_MOVES = {
  hand: id => toHand(id),
  battle: id => toTable(id, 0.5 + (Math.random() - 0.5) * 0.5, 0.17),
  mana: id => toTable(id, 0.5, 0.83, "mana"),
  shield: id => toTable(id, 0.3, 0.5, "shield"),
  deckTop: id => toDeckTop(id),
  deckBottom: id => toDeckBottom(id),
  grave: id => toTable(id, 0.75, 0.5, "grave"),
  hyper: id => toTable(id, 0.97, 0.5, "hyper"),
  temp: id => toTemp(id),
};
document.querySelectorAll("#graveActions [data-to]").forEach(b => b.onclick = () => {
  // 一覧の並び（左＝上）のまま動かす。山札の上へは、左のカードが一番上になるよう逆から積む
  const ids = graveList().map(c => c.id).filter(id => gravePicks.has(id)), to = b.dataset.to;
  if (!ids.length) return;
  gravePicks.clear();
  update(() => {
    if (to === "shuffleBottom") { shuffle(ids); ids.forEach(toDeckBottom); }   // 選んだカードを混ぜてから山札の下へ
    else (to === "deckTop" ? ids.slice().reverse() : ids).forEach(GRAVE_MOVES[to]);
  });
  if (to === "shuffleBottom") toast(`${ids.length}枚をシャッフルして山札の下に置きました`);
});
$("#btnPickAll").onclick = () => {
  const list = graveList();
  if (gravePicks.size === list.length) gravePicks.clear(); else list.forEach(c => gravePicks.add(c.id));
  renderGrave();
};
$("#btnCloseGrave").onclick = closeGrave;
$("#graveModal").addEventListener("click", e => { if (e.target.id === "graveModal") closeGrave(); });
addEventListener("keydown", e => { if (e.key === "Escape" && graveView) closeGrave(); });

// ---------- 山札のメニュー（右クリック / 長押し） ----------
const deckMenu = $("#deckMenu");
function openDeckMenu(x, y) {
  hideToolbar();
  deckMenu.style.display = "flex";
  const r = deckMenu.getBoundingClientRect();
  deckMenu.style.left = clamp(x, 8, innerWidth - r.width - 8) + "px";
  deckMenu.style.top = clamp(y, 8, innerHeight - r.height - 8) + "px";
}
function hideDeckMenu() { deckMenu.style.display = "none"; }
document.addEventListener("pointerdown", e => { if (!deckMenu.contains(e.target)) hideDeckMenu(); }, true);
const DECK_ACTIONS = {
  draw: () => update(() => toHand(state.deck[0])),
  peek: () => openPeekCount("top"),
  peekBottom: () => openPeekCount("bottom"),
  peekAll: () => openPeek(state.deck.length, "all"),
  shuffle: () => { update(() => shuffle(state.deck)); toast("山札をシャッフルしました"); },
  // 山札のいちばん上を表向きにする／裏向きに戻す（相手にも見える）。そのカードが上からいなくなったら次のカードは裏向き
  // 山札のいちばん上を表向きにしてバトルゾーンに出す
  topUp: () => update(() => { const id = state.deck[0]; toTable(id, 0.5 + (Math.random() - 0.5) * 0.5, 0.17); state.table[id].faceUp = true; }),
  // 山札のいちばん上を表向きにして一時置き場に出す
  topTemp: () => update(() => { const id = state.deck[0]; toTemp(id); state.table[id].faceUp = true; }),
};
deckMenu.querySelectorAll("[data-deck]").forEach(b => b.onclick = () => {
  hideDeckMenu();
  if (!state.deck.length && b.dataset.deck !== "shuffle") { toast("山札がありません"); return; }
  DECK_ACTIONS[b.dataset.deck]();
});

// ---------- 山札の上を見る ----------
// 1) 枚数を決める → 2) 見る。並びはドラッグで自由に入れ替えられ、その順で山札の上／下へ戻せる
let peek = null, peekPick = null;   // peek: { ids: 表示の順（左が上）, done: 行き先を決めたカード, reveal }
function peekList() { return peek ? peek.ids.filter(id => !peek.done.includes(id) && state.deck.includes(id)) : []; }
let peekFrom = "top";   // 山札の上から見るか、下から見るか
function openPeekCount(from) {
  peekFrom = from;
  $("#pcTitle").textContent = `山札の${from === "bottom" ? "下" : "上"}から何枚見ますか？`;
  // 枚数の上限は山札の枚数だけ
  const n = $("#pcN"); n.max = state.deck.length; n.value = Math.min(+n.value || 3, n.max);
  $("#peekCountModal").classList.add("open"); n.focus(); n.select();
}
$("#pcMinus").onclick = () => { $("#pcN").value = clamp((+$("#pcN").value || 1) - 1, 1, +$("#pcN").max); };
$("#pcPlus").onclick = () => { $("#pcN").value = clamp((+$("#pcN").value || 0) + 1, 1, +$("#pcN").max); };
document.querySelectorAll("#pcPresets [data-pc]").forEach(b => b.onclick = () => {
  $("#pcN").value = clamp(+b.dataset.pc, 1, +$("#pcN").max || 99);
});
$("#pcCancel").onclick = () => $("#peekCountModal").classList.remove("open");
$("#peekCountModal").addEventListener("click", e => { if (e.target.id === "peekCountModal") $("#pcCancel").click(); });
$("#pcOk").onclick = () => {
  const n = clamp(Math.floor(+$("#pcN").value || 1), 1, state.deck.length);
  $("#peekCountModal").classList.remove("open");
  openPeek(n, peekFrom);
};
$("#pcN").addEventListener("keydown", e => { if (e.key === "Enter") $("#pcOk").click(); });
function openPeek(n, from = "top") {
  if (!state.deck.length) { toast("山札がありません"); return; }
  // 下から見るときも山札の並びのまま（左が上、右がいちばん下）
  peek = { ids: from === "bottom" ? state.deck.slice(-n) : state.deck.slice(0, n), done: [], reveal: false, from }; peekPick = null;
  $("#peekTitle").textContent = from === "all" ? `山札を全部見る（${state.deck.length}枚）` : `山札の${from === "bottom" ? "下" : "上"}を見る`;
  $("#peekReveal").checked = false;
  $("#peekRevealLabel")?.classList.remove("is-on");
  $("#peekModal").classList.add("open"); save(); renderPeek();
}
function closePeek() { peek = null; peekPick = null; $("#peekModal").classList.remove("open"); save(); render(); }
let peekDragging = null;
function renderPeek() {
  if (!peek) return;
  const list = peekList();
  if (peekPick && !list.includes(peekPick)) peekPick = null;
  $("#peekHint").textContent = list.length
    ? `左が上${peek.from === "top" ? "" : "、右が山札のいちばん下"}です（${list.length}枚）。ドラッグで並べ替え、押すと行き先を選べます。`
    : "見ているカードはもうありません。";
  const box = $("#peekList"); box.innerHTML = "";
  for (const id of list) {
    const el = cardEl(state.cards[id], true); el.classList.add("mine"); el.dataset.id = id;
    if (id === peekPick) el.classList.add("selected");
    if (id === peekDragging) el.classList.add("lifted");
    bindPeekCard(el, id);
    box.appendChild(el);
  }
  $("#peekActions").classList.toggle("hidden", !peekPick);
  if (peekPick) $("#peekPickName").textContent = `${cardName(peekPick)}を`;
}
// 一覧の中でのドラッグ並べ替え（指で動かしている位置に一番近いカードの前後に差し込む）
function bindPeekCard(el, id) {
  el.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    let ghost = null;
    const onMove = ev => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        ghost = el.cloneNode(true); ghost.classList.remove("selected"); ghost.classList.add("dragging");
        document.body.appendChild(ghost); peekDragging = id; hidePreview(); renderPeek();
      }
      ghost.style.left = ev.clientX + "px"; ghost.style.top = ev.clientY + "px";
      const others = [...$("#peekList").children].filter(c => c.dataset.id !== id);
      if (!others.length) return;
      let best = null, bestD = Infinity;
      for (const c of others) {
        const r = c.getBoundingClientRect(), d = Math.hypot(ev.clientX - (r.left + r.width / 2), ev.clientY - (r.top + r.height / 2));
        if (d < bestD) { bestD = d; best = c; }
      }
      const r = best.getBoundingClientRect(), after = ev.clientX > r.left + r.width / 2;
      const list = peekList().filter(x => x !== id);
      const at = list.indexOf(best.dataset.id) + (after ? 1 : 0);
      list.splice(at, 0, id);
      if (list.join() !== peekList().join()) { peek.ids = list; renderPeek(); schedulePublish(); }
    };
    const onUp = () => {
      removeEventListener("pointermove", onMove); removeEventListener("pointerup", onUp);
      if (!ghost) { peekPick = peekPick === id ? null : id; renderPeek(); return; }
      ghost.remove(); peekDragging = null; save(); renderPeek();
    };
    addEventListener("pointermove", onMove); addEventListener("pointerup", onUp);
  });
}
function toDeckBottom(id) { takeOut(id); state.deck.push(id); }
function toTemp(id) { toTable(id, -0.09, 0.5, "temp"); }
const PEEK_MOVES = {
  hand: id => toHand(id),
  mana: id => toTable(id, 0.5, 0.83, "mana"),
  grave: id => toTable(id, 0.9, 0.5, "grave"),
  shield: id => toTable(id, 0.3, 0.5, "shield"),
  battle: id => { toTable(id, 0.5 + (Math.random() - 0.5) * 0.5, 0.17); state.table[id].faceUp = true; },
  top: id => { toDeckTop(id); peek.done.push(id); },
  bottom: id => { toDeckBottom(id); peek.done.push(id); },
  temp: id => toTemp(id),
};
document.querySelectorAll("#peekActions [data-to]").forEach(b => b.onclick = () => {
  const id = peekPick; if (!id) return;
  peekPick = null; update(() => PEEK_MOVES[b.dataset.to](id)); renderPeek();
});
document.querySelectorAll("#peekModal [data-rest]").forEach(b => b.onclick = () => {
  const rest = peekList(), to = b.dataset.rest;
  update(() => {
    if (to === "top") { rest.forEach(takeOut); state.deck.unshift(...rest); }   // 並べた順のまま山札の上へ（左が一番上）
    else if (to === "shuffle") { shuffle(state.deck); }                          // 残りは山札に入ったまま、山札ごと混ぜる
    else if (to === "bottom") rest.forEach(toDeckBottom);                        // 並べた順のまま山札の下へ（右が一番下）
    else rest.forEach(id => toTable(id, 0.9, 0.5, "grave"));
  });
  closePeek();
});
$("#peekReveal").onchange = () => {
  peek.reveal = $("#peekReveal").checked;
  $("#peekRevealLabel")?.classList.toggle("is-on", peek.reveal);
  save();
};
addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  hideDeckMenu();
  if ($("#peekCountModal").classList.contains("open")) $("#pcCancel").click();
  else if (peek) $("#peekModal [data-rest=top]").click();
});

// ---------- タップ / 裏返す ----------
const toolbar = $("#toolbar");
function positionToolbar() {
  const el = selected && state.table[selected] && document.querySelector(`#myHalf .card[data-id="${selected}"]`);
  if (!el) { hideToolbar(); return; }
  const t = state.table[selected];
  const field = t.faceUp && !t.zone && state.cards[selected].d2;   // D2フィールドはタップでなく発動（180°回す）
  $("#tbTap").textContent = field ? (t.tapped ? "元の向きに戻す" : "180°回す") : (t.tapped ? "アンタップ" : "タップ");
  $("#tbPeek").classList.toggle("hidden", t.faceUp);
  $("#tbPeek").textContent = t.peek ? "見るのをやめる" : "自分だけ見る";
  $("#tbFlip").textContent = isTwoSided(state.cards[selected]) && t.faceUp ? (t.side ? "表面にする" : "裏面にする") : (t.faceUp ? "裏にする" : "表にする");
  toolbar.style.display = "flex";
  const r = el.getBoundingClientRect(), tr = toolbar.getBoundingClientRect();
  toolbar.style.left = clamp(r.left + r.width / 2 - tr.width / 2, 8, innerWidth - tr.width - 8) + "px";
  toolbar.style.top = (r.top - tr.height - 8 < 8 ? r.bottom + 8 : r.top - tr.height - 8) + "px";
}
function hideToolbar() { toolbar.style.display = "none"; }
// 操作の対象：まとめて選んでいるカードを操作したときは、選んでいるもの全部
function targets(id) { return tableSel.has(id) && tableSel.size > 1 ? selIds() : [id]; }
$("#tbPeek").onclick = e => {
  e.stopPropagation(); const t = selected && state.table[selected]; if (!t) return;
  const to = !t.peek;
  update(() => targets(selected).forEach(i => { if (!state.table[i].faceUp) state.table[i].peek = to; }));
};
for (const [btn, fn, rev] of [["#tbTop", toDeckTop, true], ["#tbBottom", toDeckBottom], ["#tbTemp", id => toTemp(id)]]) {
  $(btn).onclick = e => {
    e.stopPropagation(); const id = selected; if (!id) return;
    const ids = targets(id); selected = null;
    if (ids.length > 1) tableSel.clear();
    update(() => (rev ? ids.slice().reverse() : ids).forEach(fn));   // 山札の上へは、選んだ順の先頭がいちばん上になるように
  };
}
// 手札のカードの右クリック（長押し）メニュー
const handMenu = $("#handMenu");
let handMenuId = null;
function openHandMenu(id, x, y) {
  handMenuId = id; hideToolbar(); hideDeckMenu();
  handMenu.style.display = "flex";
  const r = handMenu.getBoundingClientRect();
  handMenu.style.left = clamp(x, 8, innerWidth - r.width - 8) + "px";
  handMenu.style.top = clamp(y, 8, innerHeight - r.height - 8) + "px";
}
function hideHandMenu() { handMenu.style.display = "none"; handMenuId = null; }
document.addEventListener("pointerdown", e => { if (!handMenu.contains(e.target)) hideHandMenu(); }, true);
handMenu.querySelectorAll("[data-hand]").forEach(b => b.onclick = () => {
  const id = handMenuId; hideHandMenu();
  if (!id || !state.hand.includes(id)) return;
  // 選んでいる手札のカードで操作したときは、選んでいるもの全部
  const ids = handPicks.has(id) && handPicks.size > 1 ? state.hand.filter(i => handPicks.has(i)) : [id];
  if (ids.length > 1) handPicks.clear();
  const to = b.dataset.hand;
  update(() => (to === "top" ? ids.slice().reverse() : ids).forEach({ top: toDeckTop, bottom: toDeckBottom, temp: toTemp }[to]));
});
// タップ／アンタップ（押したカードだけ。まとめて選んでいるときは選んでいるもの全部）
function toggleTap(id) {
  // 押したカードに合わせて、選んでいるもの全部を同じ向きにする
  const to = !state.table[id].tapped;
  update(() => targets(id).forEach(i => state.table[i].tapped = to));
}
$("#tbTap").onclick = e => { e.stopPropagation(); if (selected) toggleTap(selected); };
$("#tbFlip").onclick = e => {
  e.stopPropagation(); if (!selected) return;
  const t = state.table[selected];
  // 両面カードは表面⇔裏面の画像を切り替える（スリーブの裏向きにはしない）。選んでいるもの全部を同じ向きに
  if (isTwoSided(state.cards[selected]) && t.faceUp) {
    const side = t.side ? 0 : 1;
    update(() => targets(selected).forEach(i => { if (isTwoSided(state.cards[i]) && state.table[i].faceUp) state.table[i].side = side; }));
  } else {
    const up = !t.faceUp;
    update(() => targets(selected).forEach(i => { state.table[i].faceUp = up; state.table[i].peek = false; }));
  }
};
document.addEventListener("pointerdown", e => { if (selected && !toolbar.contains(e.target)) { selected = null; render(); } });
addEventListener("scroll", positionToolbar, { passive: true });

// ---------- 手札の大きさ / 固定ドック / 別ウィンドウ ----------
// 下部固定ドック時は「小・中・大」と折りたたみ。別ウィンドウのときは、ウィンドウの大きさに合わせてカードが伸び縮みする
const HAND_SIZES = { s: 68, m: 92, l: 126 };
let handPrefs = { size: "m", floating: false, collapsed: false, x: null, y: null, w: null, h: null };
try { Object.assign(handPrefs, JSON.parse(localStorage.getItem("cardgame:hand") || "{}")); } catch (e) {}
function saveHandPrefs() { try { localStorage.setItem("cardgame:hand", JSON.stringify(handPrefs)); } catch (e) {} }
const GAP = 6, HEAD = 34, PAD = 12;
// ウィンドウの中に手札が全部収まる、いちばん大きいカード幅を求める
function fitHand() {
  const tray = $("#handTray");
  if (!handPrefs.floating) return;
  const n = Math.max(1, state.hand.length);
  const acts = $("#handActions"), actH = acts.classList.contains("hidden") ? 0 : acts.offsetHeight + 8;
  const W = tray.clientWidth - PAD, H = tray.clientHeight - HEAD - PAD - actH;
  let best = 30;
  for (let rows = 1; rows <= n; rows++) {
    const cols = Math.ceil(n / rows);
    const byW = (W - GAP * (cols - 1)) / cols, byH = ((H - GAP * (rows - 1)) / rows) / 1.4;
    best = Math.max(best, Math.min(byW, byH));
  }
  tray.style.setProperty("--hand-cw", Math.floor(clamp(best, 30, 400)) + "px");
}
function applyHandPrefs() {
  const tray = $("#handTray"), px = HAND_SIZES[handPrefs.size] || HAND_SIZES.m;
  tray.classList.toggle("floating", !!handPrefs.floating);
  tray.classList.toggle("collapsed", !handPrefs.floating && !!handPrefs.collapsed);
  $("#handSize").classList.toggle("hidden", !!handPrefs.floating);
  $("#btnFloatHand").textContent = handPrefs.floating ? "ドックに戻す" : "別ウィンドウ";
  const bCol = $("#btnCollapseHand");
  if (bCol) bCol.textContent = handPrefs.collapsed ? "▲ 手札を開く" : "▼ 隠す";
  document.querySelectorAll("#handSize [data-size]").forEach(b => b.classList.toggle("on", b.dataset.size === handPrefs.size));
  if (handPrefs.floating) {
    const w = handPrefs.w || Math.min(innerWidth - 32, 760), h = handPrefs.h || 260;
    placeHand(handPrefs.x ?? innerWidth - w - 16, handPrefs.y ?? innerHeight - h - 16, w, h);
    fitHand();
  } else {
    for (const k of ["width", "height", "left", "top"]) tray.style[k] = "";
    tray.style.setProperty("--hand-cw", px + "px");
  }
  syncDockSpace();
}
function placeHand(x, y, w, h) {
  w = clamp(w, 160, innerWidth); h = clamp(h, 100, innerHeight);
  x = clamp(x, 0, Math.max(0, innerWidth - 60)); y = clamp(y, 0, Math.max(0, innerHeight - 40));
  Object.assign(handPrefs, { x, y, w, h });
  Object.assign($("#handTray").style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
}
document.querySelectorAll("#handSize [data-size]").forEach(b => b.onclick = () => {
  handPrefs.size = b.dataset.size; handPrefs.collapsed = false; saveHandPrefs(); applyHandPrefs(); render();
});
$("#btnShuffleHand").onclick = () => {
  if (state.hand.length < 2) return;
  update(() => shuffle(state.hand)); toast("手札をシャッフルしました");
};
$("#btnFloatHand").onclick = () => { handPrefs.floating = !handPrefs.floating; saveHandPrefs(); applyHandPrefs(); render(); };
$("#btnCollapseHand").onclick = () => { handPrefs.collapsed = !handPrefs.collapsed; saveHandPrefs(); applyHandPrefs(); render(); };
$("#btnQuickDraw").onclick = () => {
  if (session.spectator) return;
  if (!state.deck.length) { toast("山札がありません"); return; }
  update(() => toHand(state.deck[0]));
};
$("#btnUntapAll").onclick = () => {
  if (session.spectator) return;
  const tapped = Object.values(state.table).filter(t => t.tapped);
  if (!tapped.length) return;
  update(() => Object.values(state.table).forEach(t => { t.tapped = false; }));
  toast(`${tapped.length}枚をアンタップしました`);
};
// つかんで動かす：タイトル部分なら移動、ふち・角なら大きさを変える
function dragWindow(e, dir) {
  e.preventDefault(); e.stopPropagation();
  const sx = e.clientX, sy = e.clientY, { x, y, w, h } = handPrefs;
  const onMove = ev => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (dir === "move") { placeHand(x + dx, y + dy, w, h); return; }
    let nx = x, ny = y, nw = w, nh = h;
    if (dir.includes("e")) nw = w + dx;
    if (dir.includes("s")) nh = h + dy;
    if (dir.includes("w")) { nw = w - dx; nx = x + (w - clamp(nw, 160, innerWidth)); }
    if (dir.includes("n")) { nh = h - dy; ny = y + (h - clamp(nh, 100, innerHeight)); }
    placeHand(nx, ny, nw, nh); fitHand();
  };
  const onUp = () => { removeEventListener("pointermove", onMove); removeEventListener("pointerup", onUp); saveHandPrefs(); };
  addEventListener("pointermove", onMove); addEventListener("pointerup", onUp);
}
$("#handHead").addEventListener("pointerdown", e => {
  if (!handPrefs.floating || e.target.closest("button")) return;
  dragWindow(e, "move");
});
for (const dir of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
  const g = document.createElement("div"); g.className = "rz rz-" + dir;
  g.addEventListener("pointerdown", e => { if (handPrefs.floating) dragWindow(e, dir); });
  $("#handTray").appendChild(g);
}
addEventListener("resize", () => { if (handPrefs.floating) { placeHand(handPrefs.x, handPrefs.y, handPrefs.w, handPrefs.h); fitHand(); } });
applyHandPrefs();

$("#btnUndo").onclick = undo;
addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.closest("input, textarea")) { e.preventDefault(); undo(); }
});

// ---------- 設定 / ルーム ----------
// デッキ設定：「枚数・カード名・画像URL」の表で入力（メインデッキと超次元ゾーンの2つ）。テキストでまとめて貼り付けもできる
const setupModal = $("#setupModal"), deckText = $("#deckText");
let deckRows = { main: [], hyper: [], gr: [], kindan: [] }, textMode = false;
const TBODY = { main: "#deckRows", hyper: "#hyperRows", gr: "#grRows", kindan: "#kindanRows" };
function savedDeck() { try { return localStorage.getItem("cardgame:deck"); } catch (e) { return null; } }
const countRows = rows => rows.reduce((a, r) => a + (r.name || r.img ? Math.max(0, r.n | 0) : 0), 0);
function editorText() {
  if (textMode) return deckText.value;
  const hyper = rowsToText(deckRows.hyper), gr = rowsToText(deckRows.gr), kindan = rowsToText(deckRows.kindan);
  return rowsToText(deckRows.main) + (hyper ? `\n${HYPER_MARK}\n${hyper}` : "") + (gr ? `\n${GR_MARK}\n${gr}` : "") + (kindan ? `\n${KINDAN_MARK}\n${kindan}` : "");
}
function switchDeckTab(key) {
  document.querySelectorAll(".deck-tab").forEach(t => {
    const active = t.dataset.tab === key;
    t.classList.toggle("active", active);
    t.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".deck-pane").forEach(p => p.classList.toggle("active", p.dataset.pane === key));
}
document.querySelectorAll(".deck-tab").forEach(t => t.onclick = () => switchDeckTab(t.dataset.tab));

function updateCount() {
  const sec = splitSections(editorText()), n = parseDeck(sec.main).length, h = parseDeck(sec.hyper).length, g = parseDeck(sec.gr).length, k = parseDeck(sec.kindan).length;
  const over = n > 120 || h > 20 || g > 30 || k > 10;
  $("#tabCountMain").textContent = n;
  $("#tabCountHyper").textContent = h;
  $("#tabCountGr").textContent = g;
  $("#tabCountKindan").textContent = k;
  const el = $("#deckCount");
  el.classList.toggle("is-over", over);
  el.textContent = `メイン ${n}枚 ／ 超次元 ${h}枚 ／ GR ${g}枚` + (k ? ` ／ 禁断 ${k}枚` : "") + (n > 120 ? "（メインは120枚まで）" : "") + (h > 20 ? "（超次元は20枚まで）" : "") + (g > 30 ? "（GRは30枚まで）" : "") + (k > 10 ? "（禁断は10枚まで）" : "");
}
function renderDeckRows() {
  for (const key of ["main", "hyper", "gr", "kindan"]) {
    const body = $(TBODY[key]); body.innerHTML = "";
    deckRows[key].forEach((r, i) => {
      const tr = document.createElement("tr");
      const urlCell = cls => `<td><div class="d-url-cell"><input type="text" class="${cls}" placeholder="https://..."><img class="d-thumb" alt=""></div></td>`;
      tr.innerHTML = `<td><input type="number" min="1" max="60" class="d-n"></td>
        <td><div class="d-name-cell"><input type="text" maxlength="40" class="d-name" placeholder="（なくてもOK）">${key === "main" ? `<button type="button" class="d-d2" title="横向き（ONにするとバトルゾーンで横向きに置かれます）">横向き</button>` : ""}</div></td>
        ${urlCell("d-img")}${key === "hyper" || key === "kindan" ? urlCell("d-img2") : ""}
        <td><button type="button" class="d-del" title="この行を消す">×</button></td>`;
      const n = tr.querySelector(".d-n"), name = tr.querySelector(".d-name");
      n.value = r.n; name.value = r.name;
      // 横向きの印
      const d2 = tr.querySelector(".d-d2");
      if (d2) { d2.classList.toggle("on", !!r.d2); d2.onclick = () => { r.d2 = !r.d2; d2.classList.toggle("on", r.d2); }; }
      n.oninput = () => { r.n = clamp(parseInt(n.value) || 0, 0, 60); updateCount(); };
      name.oninput = () => { r.name = name.value; updateCount(); };
      // 画像URLの欄（超次元は表面と裏面の2つ）。正しいURLなら横に小さく画像を出し、ホバーで拡大
      for (const [cls, field] of [["d-img", "img"], ["d-img2", "img2"]]) {
        const input = tr.querySelector("." + cls); if (!input) continue;
        const thumb = input.nextElementSibling;
        input.value = r[field] || "";
        const showThumb = () => { thumb.style.display = validImg(r[field]) ? "" : "none"; if (validImg(r[field])) thumb.src = r[field]; };
        thumb.referrerPolicy = "no-referrer"; thumb.onerror = () => thumb.style.display = "none"; showThumb();
        thumb.addEventListener("pointerenter", () => { if (validImg(r[field])) showPreview({ name: r.name, img: r[field], d2: !!r.d2 }); });
        thumb.addEventListener("pointerleave", hidePreview);
        input.oninput = () => { r[field] = input.value.trim(); showThumb(); updateCount(); };
      }
      tr.querySelector(".d-del").onclick = () => { deckRows[key].splice(i, 1); renderDeckRows(); };
      body.appendChild(tr);
    });
  }
  updateCount();
}
function loadEditor(text) {
  const sec = splitSections(text);
  deckRows = { main: parseRows(sec.main), hyper: parseRows(sec.hyper), gr: parseRows(sec.gr), kindan: parseRows(sec.kindan) };
  if (!deckRows.main.length) deckRows.main.push({ n: 4, name: "", img: "" });
}
function setTextMode(on) {
  if (on === textMode) return;
  if (on) deckText.value = editorText(); else loadEditor(deckText.value);
  textMode = on;
  $("#deckTableWrap").classList.toggle("hidden", on); deckText.classList.toggle("hidden", !on);
  $("#btnTextMode").textContent = on ? "表で入力する" : "テキストで貼り付け";
  if (!on) renderDeckRows(); else updateCount();
}
$("#btnSetup").onclick = () => {
  textMode = false; $("#deckTableWrap").classList.remove("hidden"); deckText.classList.add("hidden");
  $("#btnTextMode").textContent = "テキストで貼り付け";
  switchDeckTab("main");
  loadEditor(savedDeck() || SAMPLE_DECK);
  renderDeckRows(); setupModal.classList.add("open");
};
for (const [btn, key] of [["#btnAddRow", "main"], ["#btnAddHyper", "hyper"], ["#btnAddGr", "gr"], ["#btnAddKindan", "kindan"]]) {
  $(btn).onclick = () => { deckRows[key].push({ n: 1, name: "", img: "" }); renderDeckRows(); $(`${TBODY[key]} tr:last-child .d-name`)?.focus(); };
}
$("#btnTextMode").onclick = () => setTextMode(!textMode);
deckText.addEventListener("input", updateCount);
$("#btnCancelSetup").onclick = () => { hidePreview(); setupModal.classList.remove("open"); };
$("#btnStart").onclick = () => {
  const text = editorText();
  if (!parseDeck(splitSections(text).main).length) { alert("メインデッキが空です"); return; }
  hidePreview(); setupModal.classList.remove("open"); startGame(text);
};
// ---------- デッキの保存・呼び出し（Supabase の cardgame_decks） ----------
// 保存したデッキは誰でも読める。上書き・削除には保存したときの鍵が要り、鍵はこのブラウザにだけ残す
const DECK_TABLE = CFG.deckTable || "cardgame_decks";
let dbClient = null, libDeck = null, libTimer = null, libSeq = 0;   // libDeck: いま編集中のデッキ（DBから開いたもの） { id, name, author }
function db() { return dbClient || (dbClient = sb || window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: false } })); }
function deckKeys() { try { return JSON.parse(localStorage.getItem("cardgame:deckKeys") || "{}") || {}; } catch (e) { return {}; } }
function setDeckKey(id, key) { const k = deckKeys(); if (key) k[id] = key; else delete k[id]; try { localStorage.setItem("cardgame:deckKeys", JSON.stringify(k)); } catch (e) {} }
function newKey() { const a = new Uint8Array(24); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, "0")).join(""); }
const deckUrl = id => `${location.origin}${location.pathname}?deck=${id}`;
function renderLibCurrent() {
  const own = libDeck && deckKeys()[libDeck.id];
  $("#libSaveOver").classList.toggle("hidden", !own);
  $("#libCurrent").textContent = libDeck ? `いま開いているデッキ：「${libDeck.name}」` + (own ? "（自分が保存したもの。上書きできます）" : "") : "";
}
function openLibrary() {
  $("#libName").value = libDeck ? libDeck.name : "";
  $("#libAuthor").value = libDeck && deckKeys()[libDeck.id] ? libDeck.author : (session.name || "");
  renderLibCurrent();
  $("#libraryModal").classList.add("open");
  loadLibList();
}
async function saveDeckToDb(overwrite) {
  const text = editorText(), name = $("#libName").value.trim(), author = $("#libAuthor").value.trim().slice(0, 20);
  if (!parseDeck(splitSections(text).main).length) { alert("メインデッキが空です"); return; }
  if (!name) { alert("デッキ名を入れてください"); $("#libName").focus(); return; }
  const id = overwrite ? libDeck.id : null, key = overwrite ? deckKeys()[libDeck.id] : newKey();
  const { data, error } = await db().rpc("cardgame_save_deck", { p_id: id, p_key: key, p_name: name, p_author: author, p_deck: text });
  if (error) { console.error(error); toast("保存できませんでした"); return; }
  setDeckKey(data, key);
  libDeck = { id: data, name, author };
  renderLibCurrent(); loadLibList();
  try { await navigator.clipboard.writeText(deckUrl(data)); toast("保存しました（呼び出し用のリンクをコピーしました）"); } catch (e) { toast("保存しました"); }
}
async function loadLibList() {
  const seq = ++libSeq, box = $("#libList"), q = $("#libQuery").value.trim(), mine = $("#libMine").checked;
  box.innerHTML = '<div class="hint">読み込み中…</div>';
  let req = db().from(DECK_TABLE).select("id, name, author, deck, updated_at").order("updated_at", { ascending: false }).limit(50);
  if (q) { const like = `%${q.replace(/[\\%_,()*]/g, "")}%`; req = req.or(`name.ilike.${like},author.ilike.${like}`); }
  if (mine) { const ids = Object.keys(deckKeys()); if (!ids.length) { box.innerHTML = '<div class="hint">このブラウザで保存したデッキはまだありません</div>'; return; } req = req.in("id", ids); }
  const { data, error } = await req;
  if (seq !== libSeq) return;   // 新しい検索が始まっていたら捨てる
  if (error) { console.error(error); box.innerHTML = '<div class="hint">読み込めませんでした</div>'; return; }
  box.innerHTML = "";
  if (!data.length) { box.innerHTML = '<div class="hint">見つかりませんでした</div>'; return; }
  const keys = deckKeys();
  for (const d of data) {
    const sec = splitSections(d.deck), main = parseDeck(sec.main), h = parseDeck(sec.hyper).length, g = parseDeck(sec.gr).length, k = parseDeck(sec.kindan).length;
    const item = document.createElement("div"); item.className = "lib-item";
    const img = document.createElement("img"); img.alt = ""; img.referrerPolicy = "no-referrer";
    const first = main.find(c => validImg(c.img)); if (first) img.src = first.img; img.onerror = () => img.removeAttribute("src");
    const info = document.createElement("div"); info.className = "lib-info";
    const title = document.createElement("div"); title.className = "lib-title"; title.textContent = d.name;
    const meta = document.createElement("div"); meta.className = "lib-meta";
    meta.textContent = `${d.author || "名無し"} ・ メイン${main.length}枚` + (h ? ` ・ 超次元${h}枚` : "") + (g ? ` ・ GR${g}枚` : "") + (k ? ` ・ 禁断${k}枚` : "") + ` ・ ${new Date(d.updated_at).toLocaleDateString()}` + (keys[d.id] ? " ・ 自分のデッキ" : "");
    info.append(title, meta);
    const btns = document.createElement("div"); btns.className = "btns";
    const bOpen = document.createElement("button"); bOpen.className = "primary"; bOpen.textContent = "開く";
    bOpen.onclick = () => { putDeckInEditor(d); $("#libraryModal").classList.remove("open"); toast(`「${d.name}」を開きました`); };
    const bLink = document.createElement("button"); bLink.textContent = "リンク";
    bLink.onclick = async () => { try { await navigator.clipboard.writeText(deckUrl(d.id)); toast("リンクをコピーしました"); } catch (e) { prompt("このリンクでデッキを呼び出せます", deckUrl(d.id)); } };
    btns.append(bOpen, bLink);
    if (keys[d.id]) {
      const bDel = document.createElement("button"); bDel.className = "btn-ghost-danger"; bDel.textContent = "削除";
      bDel.onclick = async () => {
        if (!confirm(`「${d.name}」を削除しますか？（元に戻せません）`)) return;
        const { data: ok, error } = await db().rpc("cardgame_delete_deck", { p_id: d.id, p_key: keys[d.id] });
        if (error || !ok) { console.error(error); toast("削除できませんでした"); return; }
        setDeckKey(d.id, null); if (libDeck && libDeck.id === d.id) libDeck = null;
        renderLibCurrent(); loadLibList();
      };
      btns.append(bDel);
    }
    item.append(img, info, btns); box.appendChild(item);
  }
}
// DBのデッキをデッキ設定の表に入れる（ゲームはまだ始めない）
function putDeckInEditor(d) {
  if (textMode) setTextMode(false);
  loadEditor(d.deck); renderDeckRows();
  libDeck = { id: d.id, name: d.name, author: d.author };
}
// ?deck=<id> のリンクで来たら、そのデッキをデッキ設定に開く
async function openSharedDeck(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return;
  const { data, error } = await db().from(DECK_TABLE).select("id, name, author, deck").eq("id", id).maybeSingle();
  if (error || !data) { toast("デッキが見つかりませんでした"); return; }
  $("#btnSetup").onclick(); putDeckInEditor(data);
  toast(`「${data.name}」を開きました。「ゲーム開始」で使えます`);
}
$("#btnLibrary").onclick = openLibrary;
$("#libClose").onclick = () => $("#libraryModal").classList.remove("open");
$("#libraryModal").addEventListener("click", e => { if (e.target.id === "libraryModal") $("#libraryModal").classList.remove("open"); });
$("#libSaveNew").onclick = () => saveDeckToDb(false);
$("#libSaveOver").onclick = () => saveDeckToDb(true);
$("#libQuery").oninput = () => { clearTimeout(libTimer); libTimer = setTimeout(loadLibList, 300); };
$("#libMine").onchange = loadLibList;

// ---------- 画像からデッキを読み込む ----------
// デッキの画像（カードが格子状に並んだもの）から、カードを1枚ずつ切り出す。
// カードのあいだは白い（明るい）すき間なので、「ほぼ全部が明るい行・列」で区切る
const IMPORT_ZONES = { main: "メインデッキ", hyper: "超次元ゾーン", gr: "GRゾーン", kindan: "禁断", skip: "取り込まない" };
let importData = null;   // [{ zone, groups: [{ blob, thumb, n, fp }] }]
function runs(vals, thr, minLen) {
  const out = []; let s = -1;
  for (let i = 0; i <= vals.length; i++) {
    const v = i < vals.length ? vals[i] : 1;
    if (v < thr) { if (s < 0) s = i; } else if (s >= 0) { if (i - s > minLen) out.push([s, i - 1]); s = -1; }
  }
  return out;
}
function detectCards(cv) {
  const W = cv.width, H = cv.height, d = cv.getContext("2d").getImageData(0, 0, W, H).data;
  const light = (x, y) => { const i = (y * W + x) * 4; return Math.min(d[i], d[i + 1], d[i + 2]) >= 190; };
  const rowL = [];
  for (let y = 0; y < H; y++) { let n = 0, c = 0; for (let x = 0; x < W; x += 2) { c++; if (light(x, y)) n++; } rowL.push(n / c); }
  const rows = [];
  for (const [y0, y1] of runs(rowL, 0.98, H * 0.03)) {
    const h = y1 - y0 + 1, colL = [];
    for (let x = 0; x < W; x++) { let n = 0, c = 0; for (let y = y0; y <= y1; y += 2) { c++; if (light(x, y)) n++; } colL.push(n / c); }
    const cards = runs(colL, 0.9, W * 0.02).filter(([x0, x1]) => { const r = h / (x1 - x0 + 1); return r > 1.2 && r < 1.6; });
    if (cards.length) rows.push({ y0, y1, cards });
  }
  // 行と行のすき間が大きい（見出しなどがある）ところで、別の段（ゾーン）に分ける
  const sections = [];
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (!prev || r.y0 - prev.y1 > (r.y1 - r.y0) * 0.35) sections.push([]);
    sections[sections.length - 1].push(r);
  });
  return sections;
}
function cropCard(cv, x0, y0, x1, y1) {
  // 小さい画像は2倍まで、なめらかに拡大してから少しくっきりさせる（もとの画像が大きいほどきれい）
  const w = x1 - x0 + 1, h = y1 - y0 + 1, scale = Math.min(2, 420 / w);
  const c = document.createElement("canvas"); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cv, x0, y0, w, h, 0, 0, c.width, c.height);
  if (scale > 1.2) sharpen(c, 0.35);
  // 同じカードかどうか見分けるための小さな指紋（12×16 の明るさ）
  const f = document.createElement("canvas"); f.width = 12; f.height = 16;
  const fc = f.getContext("2d"); fc.drawImage(c, 0, 0, 12, 16);
  const fd = fc.getImageData(0, 0, 12, 16).data, fp = [];
  for (let i = 0; i < fd.length; i += 4) fp.push((fd[i] + fd[i + 1] + fd[i + 2]) / 3);
  return { canvas: c, fp };
}
// 軽いアンシャープマスク（ぼかした画像との差を足して輪郭を立たせる）
function sharpen(c, amount) {
  const ctx = c.getContext("2d"), W = c.width, H = c.height;
  const src = ctx.getImageData(0, 0, W, H), out = ctx.createImageData(W, H), s = src.data, o = out.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx; if (yy < 0 || xx < 0 || yy >= H || xx >= W) continue;
        sum += s[(yy * W + xx) * 4 + k]; n++;
      }
      o[i + k] = Math.max(0, Math.min(255, s[i + k] + amount * (s[i + k] - sum / n) * 2));
    }
    o[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
}
const fpDiff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
async function importImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch (e) { alert("画像を読み込めませんでした"); return; }
  const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  const sections = detectCards(cv);
  if (!sections.length) { alert("カードが見つかりませんでした。カードが白い背景の上に格子状に並んだ画像を選んでください。"); return; }
  const zones = ["main", "hyper", "gr"];
  importData = sections.map((rows, si) => {
    const groups = [];
    for (const r of rows) for (const [x0, x1] of r.cards) {
      const { canvas, fp } = cropCard(cv, x0 + 1, r.y0 + 1, x1 - 1, r.y1 - 1);
      const g = groups.find(g => fpDiff(g.fp, fp) < 30);   // 同じカード同士は 25 以下、別のカードは 40 前後以上
      if (g) g.n++; else groups.push({ canvas, fp, n: 1, thumb: canvas.toDataURL("image/jpeg", 0.8) });
    }
    return { zone: zones[si] || "skip", groups };
  });
  renderImport(); $("#importModal").classList.add("open");
}
function renderImport() {
  const total = importData.reduce((a, s) => a + s.groups.reduce((b, g) => b + g.n, 0), 0);
  $("#importHint").textContent = `${importData.length}つの段から、カードを${total}枚見つけました。段ごとに入れる場所を選んで、枚数がちがうところは直してください。`;
  const box = $("#importSections"); box.innerHTML = "";
  importData.forEach((sec, si) => {
    const wrap = document.createElement("div"); wrap.className = "import-sec";
    const head = document.createElement("div"); head.className = "btns"; head.style.alignItems = "center";
    const n = sec.groups.reduce((a, g) => a + g.n, 0);
    head.innerHTML = `<b>${si + 1}段目</b><span class="hint" style="margin:0">（${n}枚・${sec.groups.length}種類）</span>`;
    const sel = document.createElement("select");
    for (const [k, v] of Object.entries(IMPORT_ZONES)) { const o = document.createElement("option"); o.value = k; o.textContent = v; sel.appendChild(o); }
    sel.value = sec.zone; sel.onchange = () => { sec.zone = sel.value; };
    head.appendChild(sel); wrap.appendChild(head);
    const grid = document.createElement("div"); grid.className = "import-grid";
    sec.groups.forEach(g => {
      const item = document.createElement("div"); item.className = "import-item";
      const img = document.createElement("img"); img.src = g.thumb; img.alt = "";
      const num = document.createElement("input"); num.type = "number"; num.min = 0; num.max = 60; num.value = g.n;
      num.oninput = () => { g.n = clamp(parseInt(num.value) || 0, 0, 60); };
      item.append(img, num); grid.appendChild(item);
    });
    wrap.appendChild(grid); box.appendChild(wrap);
  });
}
let storageClient = null;
function storage() {
  if (!storageClient) storageClient = sb || window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: false } });
  return storageClient.storage.from(CFG.imageBucket);
}
async function uploadCard(canvas) {
  const blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", 0.95));
  const path = `cards/${new Date().toISOString().slice(0, 7)}/${newId()}${newId()}.jpg`;
  const { error } = await storage().upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return storage().getPublicUrl(path).data.publicUrl;
}
$("#btnImport").onclick = () => $("#importFile").click();
$("#importFile").onchange = () => { const f = $("#importFile").files[0]; $("#importFile").value = ""; if (f) importImage(f); };
$("#importCancel").onclick = () => { importData = null; $("#importModal").classList.remove("open"); };
$("#importOk").onclick = async () => {
  if (!importData) return;
  const btn = $("#importOk"); btn.disabled = true;
  const todo = importData.flatMap(s => s.zone === "skip" ? [] : s.groups.filter(g => g.n > 0).map(g => ({ s, g })));
  try {
    const rows = { main: [], hyper: [], gr: [], kindan: [] };
    let done = 0;
    for (const { s, g } of todo) {
      btn.textContent = `アップロード中 ${++done}/${todo.length}`;
      rows[s.zone].push({ n: g.n, name: "", img: await uploadCard(g.canvas), img2: "" });
    }
    if (textMode) setTextMode(false);
    for (const k of ["main", "hyper", "gr", "kindan"]) {
      if (!rows[k].length) continue;
      deckRows[k] = $("#importReplace").checked ? rows[k] : deckRows[k].filter(r => r.name || r.img).concat(rows[k]);
    }
    renderDeckRows();
    importData = null; $("#importModal").classList.remove("open");
    toast("デッキに取り込みました。内容を確かめて「ゲーム開始」を押してください");
  } catch (e) {
    console.error(e); alert("画像のアップロードに失敗しました: " + (e.message || e));
  } finally { btn.disabled = false; btn.textContent = "取り込む"; }
};

// ---------- スリーブ画像 ----------
// 画像は小さく縮めて data URL にし、このブラウザに保存する（相手にも盤面と一緒に送る）
const validSleeve = u => typeof u === "string" && u.length < 120000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(u);
function mySleeve() { try { const v = localStorage.getItem("cardgame:sleeve"); return validSleeve(v) ? v : null; } catch (e) { return null; } }
function setBack(el, url) {
  // 相手側は body に付けた自分のスリーブを引き継がないよう、未設定なら標準の裏面にする
  el.style.setProperty("--back", validSleeve(url) ? `url("${url}")` : "var(--back-default)");
}
function renderSleeveModal() {
  const s = mySleeve();
  setBack($("#sleevePreviewCard"), s);
  $("#sleeveStatusText").textContent = s ? "カスタムスリーブを設定中" : "標準の裏面を使用中";
  $("#btnResetSleeve").classList.toggle("hidden", !s);
}
$("#btnSleeve").onclick = () => { renderSleeveModal(); $("#sleeveModal").classList.add("open"); };
$("#btnPickSleeve").onclick = () => $("#sleeveFile").click();
$("#btnResetSleeve").onclick = () => {
  try { localStorage.removeItem("cardgame:sleeve"); } catch (e) {}
  save(); render(); renderSleeveModal(); toast("標準の裏面に戻しました");
};
$("#btnCloseSleeve").onclick = () => $("#sleeveModal").classList.remove("open");
$("#sleeveModal").addEventListener("click", e => { if (e.target.id === "sleeveModal") $("#sleeveModal").classList.remove("open"); });
$("#sleeveFile").onchange = () => {
  const f = $("#sleeveFile").files[0]; $("#sleeveFile").value = "";
  if (!f) return;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement("canvas"); cv.width = 240; cv.height = 336;   // カードの縦横比に切り抜く
    const ctx = cv.getContext("2d"), r = Math.max(cv.width / img.width, cv.height / img.height);
    const w = img.width * r, h = img.height * r;
    ctx.drawImage(img, (cv.width - w) / 2, (cv.height - h) / 2, w, h);
    URL.revokeObjectURL(img.src);
    const data = cv.toDataURL("image/jpeg", 0.8);
    try { localStorage.setItem("cardgame:sleeve", data); } catch (e) { toast("画像を保存できませんでした"); return; }
    save(); render(); renderSleeveModal(); toast("スリーブ画像を設定しました");
  };
  img.onerror = () => toast("画像を読み込めませんでした");
  img.src = URL.createObjectURL(f);
};

// ---------- 操作ガイド ----------
const openHelp = () => $("#helpModal").classList.add("open");
const closeHelp = () => $("#helpModal").classList.remove("open");
$("#btnHelp").onclick = openHelp;
$("#btnCloseHelp").onclick = closeHelp;
$("#helpModal").addEventListener("click", e => { if (e.target.id === "helpModal") closeHelp(); });
$("#rpsModal").addEventListener("click", e => { if (e.target.id === "rpsModal") $("#rpsClose").click(); });
addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if ($("#helpModal").classList.contains("open")) closeHelp();
  else if ($("#sleeveModal").classList.contains("open")) $("#sleeveModal").classList.remove("open");
  else if ($("#libraryModal").classList.contains("open")) $("#libraryModal").classList.remove("open");
  else if ($("#rpsModal").classList.contains("open")) $("#rpsClose").click();
  else if (setupModal.classList.contains("open")) $("#btnCancelSetup").click();
});

$("#btnInvite").onclick = async () => {
  const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(session.room)}&seat=${3 - session.seat}`;
  try { await navigator.clipboard.writeText(url); toast("招待リンクをコピーしました"); } catch (e) { prompt("このリンクを相手に送ってください", url); }
};
$("#btnWatchLink").onclick = async () => {
  const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(session.room)}&watch=1`;
  try { await navigator.clipboard.writeText(url); toast("観戦リンクをコピーしました"); } catch (e) { prompt("このリンクで観戦できます", url); }
};
$("#btnLeave").onclick = () => { location.href = location.pathname; };

// ---------- 観戦 ----------
// 観戦する人は、両方のプレイヤーが送っている盤面（裏向きのカードと手札の中身は入っていない）を見るだけ
let boards = { 1: null, 2: null }, online = { 1: false, 2: false }, watchers = 0, hands = { 1: null, 2: null };
const clientId = Math.random().toString(36).slice(2, 10);
function spectate() {
  const c = db();
  const fetchBoards = async () => {
    const { data } = await c.from(CFG.table).select("seat, board").eq("room", session.room);
    for (const r of data || []) if (r.board?.table) boards[r.seat] = r.board;
    render();
  };
  channel = c.channel("cardgame:" + session.room, { config: { presence: { key: "w" + clientId } } })
    .on("postgres_changes", { event: "*", schema: "public", table: CFG.table, filter: `room=eq.${session.room}` }, p => {
      if (p.new && (p.new.seat === 1 || p.new.seat === 2) && p.new.board?.table) { boards[p.new.seat] = p.new.board; render(); }
    })
    .on("presence", { event: "sync" }, () => {
      const ps = channel.presenceState();
      online = { 1: !!ps["1"], 2: !!ps["2"] }; watchers = Object.keys(ps).filter(k => k.startsWith("w")).length; renderStatus();
    })
    .subscribe(status => {
      if (status === "SUBSCRIBED") { if (!document.hidden) channel.track({ name: session.name, watch: true }); fetchBoards(); }
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("リアルタイム接続に失敗しました");
    });
  handCh = c.channel(`cardgame:${session.room}:hands`)
    .on("broadcast", { event: "hand" }, ({ payload }) => {
      if (!payload || (payload.seat !== 1 && payload.seat !== 2) || !Array.isArray(payload.cards)) return;
      hands[payload.seat] = payload.cards.slice(0, 120).filter(x => x && typeof x === "object"); render();
    })
    .subscribe(status => { if (status === "SUBSCRIBED") handCh.send({ type: "broadcast", event: "need", payload: {} }); });
}
// 観戦のページが見えなくなったら（スマホでアプリを切り替えた・タブを裏にした）観戦の数から外し、戻ったら入れ直す
document.addEventListener("visibilitychange", () => {
  if (!session.spectator || !channel) return;
  if (document.hidden) { channel.untrack(); lobbyCh?.untrack(); }
  else { channel.track({ name: session.name, watch: true }); if (lobbyMe) lobbyCh?.track(lobbyMe); handCh?.send({ type: "broadcast", event: "need", payload: {} }); }
});
// ページを閉じる・移るときはすぐに接続を切って、相手や一覧から早く消えるようにする
addEventListener("pagehide", () => { try { if (dbClient) dbClient.removeAllChannels(); } catch (e) {} });
addEventListener("pageshow", e => { if (e.persisted) location.reload(); });   // 戻るボタンで戻ってきたときは接続し直す
// 下にプレイヤー1、上にプレイヤー2（向かい側から見た向き）を出す。手札は枚数だけ
function renderSpectator() {
  const b1 = boards[1], b2 = boards[2];
  setBack($("#myHalf"), b1?.back); setBack($("#handTray"), b1?.back);
  const me = $("#myHalf"); me.innerHTML = ""; drawBoardHalf(me, b1, false, false);
  const oh = $("#oppHalf"); oh.innerHTML = ""; drawBoardHalf(oh, b2, true, false);
  // 手札は、プレイヤーから中身が届いていれば表向きで、まだなら裏向きで枚数だけ出す
  const handOf = (box, b, seat) => {
    box.innerHTML = "";
    const cards = b && hands[seat];
    if (cards) { for (const c of cards) box.appendChild(cardEl(c, true)); return; }
    for (let i = 0; i < (b?.hand || 0); i++) box.appendChild(cardEl({}, false));
  };
  handOf($("#oppHand"), b2, 2); handOf($("#hand"), b1, 1);
  $("#oppLabel").textContent = b2 ? `${b2.name || "プレイヤー2"}の手札（${b2.hand}枚）` : "プレイヤー2はまだ入室していません";
  $("#handLabel").textContent = b1 ? `${b1.name || "プレイヤー1"}の手札（${b1.hand}枚）` : "プレイヤー1はまだ入室していません";
  for (const [b, box, text] of [[b2, "#oppPeek", "#oppPeekText"]]) {
    const pk = b?.peek; $(box).classList.toggle("hidden", !pk);
    if (pk) $(text).textContent = `${b.name || "プレイヤー2"}さんが山札を見ています（${pk.n}枚）`;
  }
  $("#oppPeekCards").innerHTML = "";
  renderStatus();
}

// ---------- 部屋の一覧（ロビー） ----------
// 部屋にいる人は全員、共通のチャンネル「cardgame:lobby」に { room, seat, name } を出しておく。ロビーではそれを見て一覧にする
let lobbyCh = null, lobbyMe = null;
function joinLobby() {
  if (lobbyCh) return;
  lobbyCh = db().channel("cardgame:lobby", { config: { presence: { key: clientId } } })
    .on("presence", { event: "sync" }, renderRoomList)
    // 自分も何か track しないと、ほかの人の presence が届かない。ロビーで見ているだけのときは部屋なしで出しておく（一覧には出ない）
    .subscribe(status => { if (status === "SUBSCRIBED") lobbyCh.track(lobbyMe || { lobby: true }); });
}
function announceRoom(info) {
  lobbyMe = info; joinLobby();
  lobbyCh.track(info).catch(() => {});   // まだつながっていなければ、つながったときに出す
}
function roomsNow() {
  const rooms = {};
  for (const metas of Object.values(lobbyCh?.presenceState() || {})) for (const m of metas) {
    if (!m.room || !validRoom(m.room)) continue;
    const r = rooms[m.room] || (rooms[m.room] = { 1: null, 2: null, watch: 0 });
    if (m.seat === 1 || m.seat === 2) r[m.seat] = String(m.name || `プレイヤー${m.seat}`).slice(0, 20); else r.watch++;
  }
  return rooms;
}
function renderRoomList() {
  const box = $("#roomList"); if (!box) return;
  const rooms = roomsNow(), keys = Object.keys(rooms).sort((a, b) => (!!rooms[a][1] && !!rooms[a][2]) - (!!rooms[b][1] && !!rooms[b][2]) || a.localeCompare(b));
  box.innerHTML = "";
  if (!keys.length) { box.innerHTML = '<div class="hint">いま立っている部屋はありません。下で部屋を作ってください。</div>'; return; }
  for (const k of keys) {
    const r = rooms[k], row = document.createElement("div"); row.className = "room-row";
    const code = document.createElement("div"); code.className = "room-code"; code.textContent = k;
    const seats = document.createElement("div"); seats.className = "room-seats";
    for (const s of [1, 2]) {
      const b = document.createElement("button");
      b.className = "seat" + (r[s] ? " taken" : "");
      b.textContent = r[s] ? `P${s}: ${r[s]}` : `P${s}: 空き（入る）`;
      b.disabled = !!r[s];
      b.title = r[s] ? "この席には人がいます" : `プレイヤー${s}で入る`;
      b.onclick = () => enter(k, s, $("#inName").value.trim());
      seats.appendChild(b);
    }
    const w = document.createElement("button"); w.textContent = "観戦" + (r.watch ? `（${r.watch}人）` : "");
    w.onclick = () => enter(k, "watch", $("#inName").value.trim());
    seats.appendChild(w);
    row.append(code, seats); box.appendChild(row);
  }
}

function enter(room, seat, name) {
  if (room && (seat === 1 || seat === 2)) {
    const who = roomsNow()[room]?.[seat];   // 同じ席にもう人がいたら確かめる
    if (who && !confirm(`この部屋のプレイヤー${seat}には ${who} さんがいます。それでも入りますか？`)) return;
  }
  const watch = seat === "watch";
  if (watch) seat = 0;
  session = { room, seat, name: name || (watch ? "観戦者" : seat ? `プレイヤー${seat}` : "プレイヤー"), spectator: watch };
  if (name) try { localStorage.setItem("cardgame:name", session.name); } catch (e) {}
  $("#lobbyModal").classList.remove("open");
  document.body.classList.toggle("spectating", watch);
  $("#btnLeave").classList.remove("hidden");
  $("#leaveLabel").textContent = room ? "退室" : "ロビーへ";
  const badge = $("#modeBadge");
  if (watch) {
    badge.textContent = "観戦中"; badge.classList.remove("hidden");
    for (const s of ["#roomInfo", "#oppTray", "#oppHalf"]) $(s).classList.remove("hidden");
    $("#btnRps").classList.add("hidden");
    $("#roomLabel").textContent = `ルーム: ${room}`;
    history.replaceState(null, "", `?room=${encodeURIComponent(room)}&watch=1`);
    announceRoom({ room, seat: 0, name: session.name });
    spectate(); render();
    return;
  }
  badge.textContent = "ひとりで練習"; badge.classList.toggle("hidden", !!room);
  for (const s of ["#roomInfo", "#oppTray", "#oppHalf", "#btnRps"]) $(s).classList.toggle("hidden", !room);
  if (room) {
    $("#roomLabel").textContent = `ルーム: ${room} / P${seat}`;
    history.replaceState(null, "", `?room=${encodeURIComponent(room)}&seat=${seat}`);
    connect();
    announceRoom({ room, seat, name: session.name });
  }
  if (!loadLocal()) startGame(savedDeck() || SAMPLE_DECK); else { render(); schedulePublish(); }
  if (sharedDeckId) { openSharedDeck(sharedDeckId); sharedDeckId = null; }
}
let sharedDeckId = new URLSearchParams(location.search).get("deck");
const validRoom = r => /^[A-Za-z0-9_-]{1,40}$/.test(r);

(function init() {
  const params = new URLSearchParams(location.search);
  let name = ""; try { name = localStorage.getItem("cardgame:name") || ""; } catch (e) {}
  const room = params.get("room"), seat = +params.get("seat");
  $("#inName").value = name;
  $("#inRoom").value = room && validRoom(room) ? room : Math.random().toString(36).slice(2, 8);
  $("#btnRandRoom").onclick = () => { $("#inRoom").value = Math.random().toString(36).slice(2, 8); $("#lobbyError").textContent = ""; };
  $("#inRoom").oninput = () => { $("#lobbyError").textContent = ""; };
  if (room && validRoom(room) && params.get("watch")) return enter(room, "watch", name);
  if (room && validRoom(room) && (seat === 1 || seat === 2) && name) return enter(room, seat, name);
  joinLobby(); renderRoomList();
  for (const s of ["#roomInfo", "#oppTray", "#oppHalf", "#btnRps"]) $(s).classList.add("hidden");
  $("#lobbyModal").classList.add("open");
  document.querySelectorAll("#lobbyModal [data-seat]").forEach(b => b.onclick = () => {
    const r = $("#inRoom").value.trim();
    if (!validRoom(r)) { $("#lobbyError").textContent = "ルームコードは英数字・-・_ で40文字までにしてください"; return; }
    enter(r, b.dataset.seat === "watch" ? "watch" : +b.dataset.seat, $("#inName").value.trim());
  });
  $("#btnSolo").onclick = () => enter(null, 0, $("#inName").value.trim());
})();
