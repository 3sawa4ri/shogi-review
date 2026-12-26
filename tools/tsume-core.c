// 詰将棋ソルバー（js/tsume.js）の読みの中心。「n手以内に詰むか」を df-pn で最後まで読み切る。
// 作り直すとき（LLVM 18 で確認）:
//   clang --target=wasm32 -O3 -mbulk-memory -ffreestanding -nostdlib -Wl,--no-entry -Wl,-z,stack-size=4194304 -Wl,--strip-all -o js/tsume-core.wasm tools/tsume-core.c
//
// 使っている技法はどれも論文などで広く知られているもの:
//   ・df-pn（長井歩・今井浩, 2002）。子の合計のかわりに「最大値＋残りの数−1」を使う（弱証明数。同じ局面への合流で数字がふくらまない）
//   ・証明駒／反証駒: 「この持ち駒があれば詰む」「この持ち駒があっても詰まない」を覚え、持ち駒の違う同じ盤面に使い回す
//   ・手数つきの記録: 局面ごとに「t手で詰む」「f手以内には詰まない」を覚え、手数を変えて読み直すときに使い回す
//
// 約束ごと:
//   ・攻め方はいつも盤の下から上へ攻める（後手が攻め方のときは、呼ぶ側が盤を180度回して渡す）。攻め方の駒は正、玉方は負
//   ・手数 = 攻め方の手番なら詰みまでの奇数、玉方の手番なら偶数（0 = もう詰んでいる）
//   ・無駄合の決まりは js/tsume.js の冒頭のとおり。合駒の手の手数は「ふつうに読んだ手数」と
//     「合駒を取って返した形（王手の駒がそのマスへ進んだだけの形）の手数」の小さいほう
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef unsigned long long u64;
typedef signed char i8;
typedef short i16;

#ifdef __wasm__
#define EXPORT(name) __attribute__((export_name(#name)))
__attribute__((import_module("env"), import_name("now"))) double now(void); // 今の時刻（ミリ秒）
#else
#define EXPORT(name)
double now(void);
#endif

enum { P = 1, L, N, S, G, B, R, K, PP, PL, PN, PS, PB, PR };
static const u8 PROMOTE[15] = { 0, 9, 10, 11, 12, 0, 13, 14, 0, 0, 0, 0, 0, 0, 0 };
static const u8 BASE[15] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 6, 7 };

// ---- 盤 ----
// 9×9 のまわりに壁を置いた 11×13。マス = (段+2)*11 + 筋+1（段・筋は左上から0始まり）
#define SQ(r, c) (((r) + 2) * 11 + (c) + 1)
#define ROW(s) ((s) / 11 - 2)
#define COL(s) ((s) % 11 - 1)
#define NSQ 143
#define WALL 99
static i8 bd[NSQ];
static u8 hand[2][8];  // [攻め方, 玉方][駒種1..7]
static int king[2];    // 玉のマス（なければ 0）
static u64 hash;       // 盤の駒と「駒の総数」から作るキー（手番と持ち駒は入れない）
static u64 zob[29][NSQ], zobTurn, zobTotal[8][19];

static const int DIR[8] = { -11, -12, -10, -1, 1, 11, 10, 12 }; // 上 左上 右上 左 右 下 左下 右下
static const u8 OPP[8] = { 5, 7, 6, 4, 3, 0, 2, 1 };
// 攻め方から見た利き（ビット = 向き）
#define M_GOLD 0x3f // 上 左上 右上 左 右 下
static const u8 STEP[15] = { 0, 0x01, 0, 0, 0xc7, M_GOLD, 0, 0, 0xff, M_GOLD, M_GOLD, M_GOLD, M_GOLD, 0x39, 0xc6 };
static const u8 SLIDE[15] = { 0, 0, 0x01, 0, 0, 0, 0xc6, 0x39, 0, 0, 0, 0, 0, 0xc6, 0x39 };

static inline int isSide(int v, int side) { return side ? v < 0 : v > 0 && v != WALL; }

// side の駒が s に利いているか
static int attacked(int s, int side) {
  for (int d = 0; d < 8; d++) {
    int x = s + DIR[d], v = bd[x], near = 1;
    while (!v) { x += DIR[d]; v = bd[x]; near = 0; }
    if (!isSide(v, side)) continue;
    int t = side ? -v : v, m = 1 << (side ? d : OPP[d]);
    if ((SLIDE[t] & m) || (near && (STEP[t] & m))) return 1;
  }
  int k = side ? -N : N, f = side ? -22 : 22;
  return bd[s + f - 1] == k || bd[s + f + 1] == k;
}

// s に利いている side の駒のマスを out に入れ、数を返す（玉も含む）
static int attackers(int s, int side, int *out) {
  int n = 0;
  for (int d = 0; d < 8; d++) {
    int x = s + DIR[d], v = bd[x], near = 1;
    while (!v) { x += DIR[d]; v = bd[x]; near = 0; }
    if (!isSide(v, side)) continue;
    int t = side ? -v : v, m = 1 << (side ? d : OPP[d]);
    if ((SLIDE[t] & m) || (near && (STEP[t] & m))) out[n++] = x;
  }
  int k = side ? -N : N, f = side ? -22 : 22;
  if (bd[s + f - 1] == k) out[n++] = s + f - 1;
  if (bd[s + f + 1] == k) out[n++] = s + f + 1;
  return n;
}

// ---- 手 ----
// 手 = 移動元 | 移動先<<8 | 駒種<<16 | 成り<<20。移動元 0 = 打つ手。SHIFT = 合駒を取って返した形にする「手」
#define MV(from, to, t, pro) ((u32)(from) | (u32)(to) << 8 | (u32)(t) << 16 | (u32)(pro) << 20)
#define FROM(m) ((int)((m) & 255))
#define TO(m) ((int)((m) >> 8 & 255))
#define PC(m) ((int)((m) >> 16 & 15))
#define PRO(m) ((int)((m) >> 20 & 1))
#define SHIFT (1u << 21)

static inline void put(int s, int v) {
  if (bd[s]) hash ^= zob[bd[s] + 14][s];
  bd[s] = (i8)v;
  if (v) hash ^= zob[v + 14][s];
}

// 手を指す。取った駒（なければ0）を返す
static int play(u32 m, int side) {
  int to = TO(m), t = PC(m), sg = side ? -1 : 1, cap = bd[to];
  if (cap) hand[side][BASE[cap < 0 ? -cap : cap]]++;
  if (FROM(m)) put(FROM(m), 0); else hand[side][t]--;
  put(to, sg * (PRO(m) ? PROMOTE[t] : t));
  if (t == K) king[side] = to;
  return cap;
}

static void undo(u32 m, int side, int cap) {
  int to = TO(m), t = PC(m), sg = side ? -1 : 1;
  put(to, cap);
  if (FROM(m)) put(FROM(m), sg * t); else hand[side][t]++;
  if (cap) hand[side][BASE[cap < 0 ? -cap : cap]]--;
  if (t == K) king[side] = FROM(m);
}

static inline int inCheck(int side) { return king[side] && attacked(king[side], 1 - side); }

// 玉のとなりに打たれた歩（マス s）の王手で side が詰んでいるか（打ち歩詰めの判定）
static int pawnMate(int side, int s) {
  int k = king[side], sg = side ? -1 : 1, a[12];
  for (int d = 0; d < 8; d++) {
    int x = k + DIR[d], v = bd[x];
    if (v == WALL || isSide(v, side)) continue;
    bd[k] = 0;
    int ok = !attacked(x, 1 - side);
    bd[k] = (i8)(sg * K);
    if (ok) return 0;
  }
  int n = attackers(s, side, a);
  for (int i = 0; i < n; i++) {
    if (a[i] == k) continue;
    int v = bd[a[i]], c = bd[s];
    bd[a[i]] = 0; bd[s] = (i8)v;
    int ok = !attacked(k, 1 - side);
    bd[a[i]] = (i8)v; bd[s] = (i8)c;
    if (ok) return 0;
  }
  return 1;
}

static inline int promotable(int t) { return t < K && t != G; }

// 玉方の玉に王手がかかるマスを駒種ごとに調べたもの
typedef struct { u16 at[NSQ]; u8 line[NSQ], disc[NSQ]; int sq[80], n; } Aim;

static void aim(Aim *a) {
  __builtin_memset(a, 0, sizeof *a);
  int k = king[1];
  for (int d = 0; d < 8; d++) {
    int m = 1 << OPP[d], x = k + DIR[d], near = 1;
    for (;; x += DIR[d], near = 0) {
      if (bd[x] == WALL) break;
      if (isSide(bd[x], 0)) { // 攻め方の駒: どくと後ろの駒の王手になるか
        int y = x + DIR[d];
        while (!bd[y]) y += DIR[d];
        if (isSide(bd[y], 0) && (SLIDE[bd[y]] & m)) {
          a->disc[x] = (u8)(d + 1);
          for (int z = k + DIR[d]; z != y; z += DIR[d]) a->line[z] = (u8)(d + 1);
        }
        break;
      }
      int bits = 0;
      for (int t = 1; t <= 14; t++) if (t != K && ((SLIDE[t] & m) || (near && (STEP[t] & m)))) bits |= 1 << t;
      if (bits) { a->at[x] |= (u16)bits; a->sq[a->n++] = x; }
      if (bd[x]) break;
    }
  }
  for (int e = -1; e <= 1; e += 2) {
    int x = k + 22 + e;
    if (bd[x] == WALL || isSide(bd[x], 0)) continue;
    a->at[x] |= 1 << N; a->sq[a->n++] = x;
  }
}

static int pawnOn(int s, int side) { // その筋に side の歩があるか（二歩の判定）
  int p = side ? -P : P;
  for (int x = SQ(0, COL(s)); x < SQ(9, 0); x += 11) if (bd[x] == p) return 1;
  return 0;
}

// side が駒種 t を s（空きマス）に打てるか。打ち歩詰めは見ない
static int canDrop(int t, int s, int side) {
  int r = side ? 8 - ROW(s) : ROW(s);
  if ((t == P || t == L) && r == 0) return 0;
  if (t == N && r <= 1) return 0;
  return !(t == P && pawnOn(s, side));
}

static u32 *addMove(u32 *o, int from, int to, int t, int side) {
  int rf = side ? 8 - ROW(from) : ROW(from), rt = side ? 8 - ROW(to) : ROW(to);
  if (promotable(t) && (rf <= 2 || rt <= 2)) *o++ = MV(from, to, t, 1);
  if (!(((t == P || t == L) && rt == 0) || (t == N && rt <= 1))) *o++ = MV(from, to, t, 0);
  return o;
}

// 攻め方の王手になる手（自玉の王手放置と打ち歩詰めは除く）。a は aim() の結果
static int genChecks(u32 *out, const Aim *a) {
  u32 tmp[8], *o = out;
  if (!king[1]) return 0;
  for (int r = 0; r < 9; r++) for (int s = SQ(r, 0), e = s + 9; s < e; s++) {
    int t = bd[s];
    if (t <= 0) continue;
    int disc = a->disc[s];
    int step = STEP[t], slide = SLIDE[t];
    for (int d = 0; d < 10; d++) {
      int x;
      if (d < 8) { if (!((step | slide) >> d & 1)) continue; x = s + DIR[d]; }
      else { if (t != N) break; x = s - 22 + (d == 8 ? -1 : 1); }
      for (;; x += DIR[d]) {
        if (bd[x] == WALL || isSide(bd[x], 0)) break;
        int un = disc && a->line[x] != disc;
        if (un || a->at[x]) {
          u32 *q = addMove(tmp, s, x, t, 0);
          for (u32 *p = tmp; p < q; p++) if (un || (a->at[x] >> (PRO(*p) ? PROMOTE[t] : t) & 1)) *o++ = *p;
        }
        if (d >= 8 || bd[x] || !(slide >> d & 1)) break;
      }
    }
  }
  if (king[0]) { // 自玉に王手がかかる手を除く
    u32 *q = out;
    for (u32 *p = out; p < o; p++) {
      int c = play(*p, 0);
      if (!inCheck(0)) *q++ = *p;
      undo(*p, 0, c);
    }
    o = q;
  }
  int own = inCheck(0);
  for (int i = 0; i < a->n; i++) {
    int x = a->sq[i];
    if (bd[x]) continue;
    for (int t = R; t >= P; t--) {
      if (!hand[0][t] || !(a->at[x] >> t & 1) || !canDrop(t, x, 0)) continue;
      if (own || t == P) {
        bd[x] = (i8)t;
        int bad = (own && inCheck(0)) || (t == P && pawnMate(1, x));
        bd[x] = 0;
        if (bad) continue;
      }
      *o++ = MV(0, x, t, 0);
    }
  }
  return (int)(o - out);
}

// 王手されている玉方の応手。盤の駒を動かす手が先、打つ合駒はマスごとにまとめて後ろに並べる。
// gap には、合駒を打てるマス（玉と王手の駒のあいだ）を入れて数を *ng に返す
static int genEvasions(u32 *out, int *gap, int *ng) {
  u32 *o = out;
  int k = king[1], ck[12], a[12];
  *ng = 0;
  int nc = attackers(k, 0, ck);
  for (int d = 0; d < 8; d++) {
    int x = k + DIR[d], v = bd[x];
    if (v == WALL || isSide(v, 1)) continue;
    bd[k] = 0;
    if (!attacked(x, 0)) *o++ = MV(k, x, K, 0);
    bd[k] = -K;
  }
  if (nc != 1) return (int)(o - out);
  int sq[9], ns = 0;
  sq[ns++] = ck[0];
  for (int d = 0; d < 8; d++) {
    int x = k + DIR[d];
    while (!bd[x]) x += DIR[d];
    if (x == ck[0]) for (x = k + DIR[d]; x != ck[0]; x += DIR[d]) { sq[ns++] = x; gap[(*ng)++] = x; }
  }
  for (int i = 0; i < ns; i++) {
    int n = attackers(sq[i], 1, a);
    for (int j = 0; j < n; j++) {
      if (a[j] == k) continue;
      int v = bd[a[j]], c = bd[sq[i]]; // 動かした駒で自玉があかないか
      bd[a[j]] = 0; bd[sq[i]] = (i8)v;
      int bad = attacked(k, 0);
      bd[a[j]] = (i8)v; bd[sq[i]] = (i8)c;
      if (!bad) o = addMove(o, a[j], sq[i], -v, 1);
    }
  }
  for (int i = 0; i < *ng; i++) for (int t = P; t <= R; t++) {
    if (!hand[1][t] || !canDrop(t, gap[i], 1)) continue;
    if (t == P && king[0] == gap[i] + 11) { // 玉方の歩の合駒が、攻め方の玉を打ち歩詰めにする形
      bd[gap[i]] = -P;
      int bad = pawnMate(0, gap[i]);
      bd[gap[i]] = 0;
      if (bad) continue;
    }
    *o++ = MV(0, gap[i], t, 0);
  }
  return (int)(o - out);
}

// マス s に打った合駒を取って玉方に返した形（王手の駒が s へ進んだだけの形）の一覧。
// 進んだ駒だけが王手をかけている形に限る（王手の駒が玉に近づく一方なので、読みが必ず終わる）
static int genShifts(u32 *out, int s) {
  u32 *o = out;
  int a[12], n = attackers(s, 0, a), k = king[1];
  for (int i = 0; i < n; i++) {
    int v = bd[a[i]];
    u32 tmp[2], *q = addMove(tmp, a[i], s, v, 0);
    for (u32 *p = tmp; p < q; p++) {
      int c = play(*p, 0);
      int ok = attacked(k, 0) && !inCheck(0);
      if (ok) { i8 w = bd[s]; bd[s] = WALL; ok = !attacked(k, 0); bd[s] = w; }
      undo(*p, 0, c);
      if (ok) *o++ = *p | SHIFT;
    }
  }
  return (int)(o - out);
}

// ---- 持ち駒の比較 ----
// 持ち駒を1つの数にまとめる（各駒種の上に1ビットずつ空けて、大小をまとめて比べられるようにする）
static const u8 HS[8] = { 0, 0, 6, 10, 14, 18, 22, 25 };
static const u8 HW[8] = { 0, 31, 7, 7, 7, 7, 3, 3 };
#define GUARD (1u << 5 | 1u << 9 | 1u << 13 | 1u << 17 | 1u << 21 | 1u << 24 | 1u << 27)
#define HAND_ALL (~GUARD & 0xfffffffu)
#define CNT(h, t) ((int)((h) >> HS[t] & HW[t]))
static inline u32 pack(void) {
  u32 h = 0;
  for (int t = P; t <= R; t++) h |= (u32)hand[0][t] << HS[t];
  return h;
}
static inline int covers(u32 a, u32 b) { return (((a | GUARD) - b) & GUARD) == GUARD; } // どの駒種も a が b 以上か
static u32 maxHand(u32 a, u32 b) {
  u32 h = 0;
  for (int t = P; t <= R; t++) { int x = CNT(a, t), y = CNT(b, t); h |= (u32)(x > y ? x : y) << HS[t]; }
  return h;
}
static u32 minHand(u32 a, u32 b) {
  u32 h = 0;
  for (int t = P; t <= R; t++) { int x = CNT(a, t), y = CNT(b, t); h |= (u32)(x < y ? x : y) << HS[t]; }
  return h;
}
static inline u32 setHand(u32 h, int t, int n) { return (h & ~((u32)HW[t] << HS[t])) | (u32)n << HS[t]; }
static inline u32 incHand(u32 h, int t) { return CNT(h, t) < HW[t] ? h + (1u << HS[t]) : h; }
static inline u32 decHand(u32 h, int t) { return CNT(h, t) ? h - (1u << HS[t]) : h; }

// ---- 読みの結果と、その記録（置換表） ----
#define INF 1000000000u
#define NEVER 9000 // 「何手かけても詰まない」
// pn = 0: 持ち駒 hand 以上なら len 手で詰む。dn = 0: 持ち駒 hand 以下なら len 手以内には詰まない。どちらでもなければ途中
typedef struct { u32 pn, dn, hand; int len; } Val;
typedef struct { u64 key; u32 hand, pn, dn; i16 n, len; u16 work, gen; } Entry;
#define WAY 8
static Entry *tt;
static u32 ttMask; // 組の数 − 1
static u16 gen;

static Val look(u64 key, u32 h, int n) {
  Entry *e = tt + (u32)(key >> 32 & ttMask) * WAY;
  Val best = { 1, 1, 0, -1 };
  int found = 0;
  for (int i = 0; i < WAY; i++, e++) {
    if (e->key != key) continue;
    if (!e->pn) {
      if (e->len <= n && covers(h, e->hand) && (found != 2 || e->len < best.len)) { best = (Val){ 0, INF, e->hand, e->len }; found = 2; }
    } else if (found == 2) continue;
    else if (!e->dn) {
      if (e->len >= n && covers(e->hand, h)) { best = (Val){ INF, 0, e->hand, e->len }; found = 2; }
    } else if (e->hand == h && !found) { best = (Val){ e->pn, e->dn, h, -1 }; found = 1; }
  }
  if (!found) best.len = -2; // 記録なし
  return best;
}

static void save(u64 key, u32 h, int n, const Val *v, u32 nodes) {
  Entry *e = tt + (u32)(key >> 32 & ttMask) * WAY, *to = 0;
  u32 low = ~0u;
  int kind = !v->pn ? 0 : !v->dn ? 1 : 2;
  u32 kh = kind == 2 ? h : v->hand;
  for (int i = 0; i < WAY; i++, e++) {
    if (e->key == key) {
      int k = !e->pn ? 0 : !e->dn ? 1 : 2;
      if (k == 2 && e->hand == h) { e->gen = gen; to = e; low = 0; continue; }
      // 新しい記録に含まれる古い記録は消す
      if (k == kind && ((kind == 0 && covers(e->hand, kh) && v->len <= e->len) || (kind == 1 && covers(kh, e->hand) && v->len >= e->len))) {
        if (low) { to = e; low = 0; } else e->key = 0;
        continue;
      }
    }
    u32 w = !e->key ? 0 : e->gen != gen ? 1 : 2 + e->work;
    if (w < low) { low = w; to = e; }
  }
  u32 w = nodes > 65000 ? 65000 : nodes;
  *to = (Entry){ key, kh, v->pn, v->dn, (i16)n, (i16)v->len, (u16)w, gen };
}

// ---- 探索 ----
typedef struct { u32 mv; u64 key; u32 hand; Val v; } Sub;            // 次に読む局面
typedef struct { int q, x, nx, sq; } Kid;                             // 玉方の応手: ふつうの局面 q と、取って返した形 x から nx 個
#define ARENA 60000
static Sub arena[ARENA];
static int top;
static u32 nodes, limitNodes;
static double deadline;
static int stop;

static inline u32 add(u32 a, u32 b) { return a >= INF || b >= INF ? INF : a + b >= INF ? INF - 1 : a + b; }

// 手 m のあとの局面のキーと持ち駒を調べ、記録があれば写す
static void peek(Sub *s, u32 m, int or, int n) {
  int side = or || (m & SHIFT) ? 0 : 1, turn = or || (m & SHIFT) ? 1 : 0; // turn: 指したあとが玉方の番か
  int cap = play(m, side);
  s->mv = m; s->key = hash ^ (turn ? zobTurn : 0); s->hand = pack();
  if (!turn && n <= 0) s->v = (Val){ INF, 0, HAND_ALL, 0 };
  else s->v = look(s->key, s->hand, n);
  if (s->v.len == -2) {
    s->v = (Val){ 1, 1, 0, -1 };
#ifndef NOINIT
    if (turn) { // 玉方の番: 逃げ道の数を目安にする
      int c = 0, k = king[1];
      bd[k] = 0;
      for (int d = 0; d < 8; d++) { int x = k + DIR[d], v = bd[x]; if (v != WALL && !isSide(v, 1) && !attacked(x, 0)) c++; }
      bd[k] = -K;
      int a[12], at = TO(m), na = attackers(at, 1, a);
      for (int i = 0; i < na; i++) if (a[i] != k) { c++; break; }
      s->v.pn = 1 + (u32)c; s->v.dn = c > 2 ? 1 : 2;
    }
#endif
  }
  undo(m, side, cap);
}

static Val mid(int or, int n, u32 thpn, u32 thdn);

// 局面 s を読み進めて、結果を s->v に入れる
static void dig(Sub *s, int or, int n, u32 thpn, u32 thdn) {
  int side = or || (s->mv & SHIFT) ? 0 : 1, child = !(or || (s->mv & SHIFT));
  int cap = play(s->mv, side);
  s->v = mid(child, n, thpn, thdn);
  undo(s->mv, side, cap);
}

static inline u32 widen(u32 x) { return x >= INF ? INF : x + x / 4 + 1; } // 次点よりすこし先まで続けて読む

// いまの局面を読む。or: 攻め方の手番か。証明数が thpn、反証数が thdn に届くか、詰む・詰まないが決まるまで
static Val mid(int or, int n, u32 thpn, u32 thdn) {
  u32 start = nodes++;
  if (nodes >= limitNodes || ((nodes & 1023) == 0 && now() > deadline)) stop = 1;
  u64 key = hash ^ (or ? 0 : zobTurn);
  u32 h = pack();
  int base = top;
  Val r;
  u32 mv[600];
  if (or) {
    Aim a;
    aim(&a);
    int c = genChecks(mv, &a);
    Sub *k = arena + base;
    if (base + c > ARENA) { stop = 1; return (Val){ 1, 1, 0, -1 }; }
    top += c;
    for (int i = 0; i < c; i++) { peek(k + i, mv[i], 1, n - 1); if (!k[i].v.pn) { c = i + 1; break; } }
    for (;;) {
      u32 b1 = INF, b2 = INF, mx = 0, cnt = 0;
      int best = -1;
      for (int i = 0; i < c; i++) {
        Val *v = &k[i].v;
        if (!v->dn) continue;
        if (best < 0 || v->pn < b1 || (v->pn == b1 && v->dn > k[best].v.dn)) { b2 = b1; b1 = v->pn; best = i; } else if (v->pn < b2) b2 = v->pn;
        if (v->dn > mx) mx = v->dn;
        cnt++;
      }
      if (best < 0) { // どの王手でも詰まない
        r = (Val){ INF, 0, HAND_ALL, NEVER };
        for (int i = 0; i < c; i++) {
          u32 g = k[i].v.hand;
          if (!FROM(k[i].mv)) g = incHand(g, PC(k[i].mv));
          else if (bd[TO(k[i].mv)]) g = decHand(g, BASE[-bd[TO(k[i].mv)]]);
          r.hand = minHand(r.hand, g);
          int f = k[i].v.len >= NEVER ? NEVER : k[i].v.len + 1;
          if (f < r.len) r.len = f;
        }
        for (int t = P; t <= R; t++) { // 持っていない駒でも、あれば王手できるなら「あっても詰まない」とは言えない
          if (hand[0][t]) continue;
          for (int i = 0; i < a.n; i++) if (!bd[a.sq[i]] && (a.at[a.sq[i]] >> t & 1) && canDrop(t, a.sq[i], 0)) { r.hand = setHand(r.hand, t, 0); break; }
        }
        break;
      }
      if (!b1) { // 詰む
        Sub *s = k + best;
        u32 g = s->v.hand;
        if (!FROM(s->mv)) g = incHand(g, PC(s->mv));
        else if (bd[TO(s->mv)]) g = decHand(g, BASE[-bd[TO(s->mv)]]);
        r = (Val){ 0, INF, g, s->v.len + 1 };
        break;
      }
      u32 dn = add(mx, cnt - 1);
      if (stop || b1 >= thpn || dn >= thdn) { r = (Val){ b1, dn, 0, -1 }; break; }
      u32 tp = widen(b2), td = thdn >= INF ? INF : thdn - (cnt - 1);
      dig(k + best, 1, n - 1, tp < thpn ? tp : thpn, td);
    }
  } else {
    int gap[9], ng, sx[9], sn[9];
    int c = genEvasions(mv, gap, &ng);
    Kid kid[200];
    Sub *k = arena + base;
    if (base + c + 9 * 24 > ARENA) { stop = 1; return (Val){ 1, 1, 0, -1 }; }
    top += c;
    int lose = -1; // 詰みを逃れる応手
    for (int i = 0; i < c && lose < 0; i++) {
      kid[i] = (Kid){ i, 0, 0, -1 };
      if (!FROM(mv[i])) {
        int g = 0;
        while (gap[g] != TO(mv[i])) g++;
        if (!i || FROM(mv[i - 1]) || TO(mv[i - 1]) != TO(mv[i])) { // このマスの「取って返した形」は駒種によらず同じ
          u32 xs[24];
          sx[g] = top; sn[g] = genShifts(xs, gap[g]);
          for (int j = 0; j < sn[g]; j++) peek(arena + top++, xs[j], 0, n);
        }
        kid[i].x = sx[g]; kid[i].nx = sn[g]; kid[i].sq = g;
      }
      peek(k + i, mv[i], 0, n - 1);
      if (!k[i].v.dn) {
        int all = 1;
        for (int j = 0; j < kid[i].nx; j++) if (arena[kid[i].x + j].v.dn) all = 0;
        if (all) lose = i;
      }
    }
    for (;;) {
      u32 b1 = INF, b2 = INF, mx = 0, cnt = 0, bp = 0;
      int best = -1;
      for (int i = 0; i < c && lose < 0; i++) {
        u32 pn = k[i].v.pn, dn = k[i].v.dn;
        for (int j = 0; j < kid[i].nx; j++) {
          Val *v = &arena[kid[i].x + j].v;
          if (v->pn < pn) pn = v->pn;
          dn = add(dn, v->dn);
        }
        if (!pn) continue;
        if (!dn) { lose = i; break; }
        if (best < 0 || dn < b1 || (dn == b1 && pn > bp)) { b2 = b1; b1 = dn; best = i; bp = pn; } else if (dn < b2) b2 = dn;
        if (pn > mx) mx = pn;
        // 同じマスへの合駒は、まとめて1つと数える
        if (kid[i].sq < 0 || i + 1 >= c || kid[i + 1].sq != kid[i].sq) cnt++;
      }
      if (lose >= 0) {
        Sub *s = k + lose;
        r = (Val){ INF, 0, s->v.hand, s->v.len >= NEVER ? NEVER : s->v.len + 1 };
        if (!FROM(s->mv)) {
          int t = PC(s->mv), m = hand[0][t] + hand[1][t] - 1; // 玉方がこの駒を1枚は持っていること
          for (int j = 0; j < kid[lose].nx; j++) {
            Val *v = &arena[kid[lose].x + j].v;
            r.hand = minHand(r.hand, v->hand);
            if (v->len < r.len) r.len = v->len;
          }
          if (CNT(r.hand, t) > m) r.hand = setHand(r.hand, t, m);
        }
        break;
      }
      if (best < 0) { // どう応じても詰む
        r = (Val){ 0, INF, 0, 0 };
        for (int i = 0; i < c; i++) {
          Val *w = 0;
          int len = 0;
          if (!k[i].v.pn) { w = &k[i].v; len = w->len + 1; }
          for (int j = 0; j < kid[i].nx; j++) {
            Val *v = &arena[kid[i].x + j].v;
            if (!v->pn && (!w || v->len < len)) { w = v; len = v->len; }
          }
          if (len > r.len) r.len = len;
          r.hand = maxHand(r.hand, w->hand);
        }
        // 玉方が持っていない駒は、攻め方の持ち駒が減ると合駒に使われうるので、いまの枚数を条件に入れる
        if (ng) for (int t = P; t <= R; t++) if (!hand[1][t] && hand[0][t]) r.hand = setHand(r.hand, t, hand[0][t]);
        break;
      }
      u32 pn = add(mx, cnt ? cnt - 1 : 0);
      if (stop || pn >= thpn || b1 >= thdn) { r = (Val){ pn, b1, 0, -1 }; break; }
      u32 tp = thpn >= INF ? INF : thpn - (cnt ? cnt - 1 : 0), td = widen(b2);
      if (td > thdn) td = thdn;
      Kid *q = kid + best;
      if (!q->nx) dig(k + best, 0, n - 1, tp, td);
      else {
        // 合駒の手: 「合駒のあと詰む」か「取って返した形が詰む（無駄合）」のどちらかを示せばよい。詰みそうなほうを読む
        Sub *w = k + best;
        u32 p1 = w->v.dn ? w->v.pn : INF, p2 = INF;
        for (int j = 0; j < q->nx; j++) {
          Sub *x = arena + q->x + j;
          u32 y = x->v.dn ? x->v.pn : INF;
          if (y <= p1) { p2 = p1; p1 = y; w = x; } else if (y < p2) p2 = y;
        }
        u32 rest = b1 - w->v.dn, tq = widen(p2);
        dig(w, 0, w == k + best ? n - 1 : n, tq < tp ? tq : tp, td >= INF ? INF : td - rest);
      }
    }
  }
  top = base;
  if (!stop || !r.pn || !r.dn) save(key, h, n, &r, nodes - start);
  return r;
}

// ---- 呼び出し口 ----
static i8 io[100]; // 受け渡し: [0..80] 盤（左上から）、[81..87] 攻め方の持ち駒、[88..94] 玉方の持ち駒
static u32 moves[600];
static Val last;

static u64 rnd = 88172645463325252ull;
static u64 next(void) { rnd ^= rnd << 13; rnd ^= rnd >> 7; rnd ^= rnd << 17; return rnd * 2685821657736338717ull; }

EXPORT(buffer) i8 *buffer(void) { return io; }
EXPORT(moveList) u32 *moveList(void) { return moves; }

// 最初の1回: 乱数と記録の場所を用意する（mem から 2^bits 件。1件32バイト）
EXPORT(setup) void setup(void *mem, int bits) {
  for (int i = 0; i < 29; i++) for (int s = 0; s < NSQ; s++) zob[i][s] = next();
  for (int i = 0; i < 8; i++) for (int s = 0; s < 19; s++) zobTotal[i][s] = next();
  zobTurn = next();
  tt = (Entry *)mem;
  ttMask = (1u << bits) / WAY - 1;
  gen = 1;
}

// 新しい問題を読み始める（前の問題の記録は、場所が足りなくなったら先に捨てる）
EXPORT(fresh) void fresh(void) { gen++; }

// io の局面を読み込む
EXPORT(load) void load(void) {
  int total[8] = { 0 };
  king[0] = king[1] = 0; hash = 0;
  for (int s = 0; s < NSQ; s++) bd[s] = WALL;
  for (int i = 0; i < 81; i++) {
    int s = SQ(i / 9, i % 9), v = io[i], a = v < 0 ? -v : v;
    bd[s] = 0;
    if (!v) continue;
    put(s, v);
    if (a == K) king[v < 0] = s; else total[BASE[a]]++;
  }
  for (int t = P; t <= R; t++) {
    hand[0][t] = (u8)io[80 + t]; hand[1][t] = (u8)io[87 + t];
    total[t] += hand[0][t] + hand[1][t];
    hash ^= zobTotal[t][total[t] > 18 ? 18 : total[t]];
  }
}

// 読み込んだ局面が n 手以内に詰むか。or: 攻め方の手番か。1 = 詰む、0 = 詰まない、-1 = 決まらない
EXPORT(prove) int prove(int or, int n, u32 budget, double until) {
  if (or && n <= 0) { last.len = 0; return 0; }
  top = 0; nodes = 0; limitNodes = budget; deadline = until; stop = 0;
  last = look(hash ^ (or ? 0 : zobTurn), pack(), n);
  if (last.pn && last.dn) last = mid(or, n, INF, INF);
  return !last.pn ? 1 : !last.dn ? 0 : -1;
}
EXPORT(length) int length(void) { return last.len; } // prove が 1 のとき: 見つかった詰みの手数
EXPORT(count) u32 count(void) { return nodes; }

// 王手されている玉方が、マス i（0〜80）に打った合駒を取って返した形の一覧を moves に入れて数を返す（無駄合の判定用）
EXPORT(shifts) int shifts(int i) { return genShifts(moves, SQ(i / 9, i % 9)); }

// 読み込んだ局面の、王手になる手（or）／王手への応手（!or）を moves に入れて数を返す
EXPORT(list) int list(int or) {
  int gap[9], ng;
  Aim a;
  if (!or) return genEvasions(moves, gap, &ng);
  aim(&a);
  return genChecks(moves, &a);
}
