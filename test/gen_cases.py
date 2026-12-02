"""cmp.mjs で使う検証データ（cases.json）を作る。
python-shogi の合法手と、js/shogi.js の合法手を突き合わせるためのもの。
使い方: pip install python-shogi && python gen_cases.py
"""
import json
import random
import shogi

random.seed(11)
out = []
while len(out) < 2500:
    b = shogi.Board()
    for i in range(random.randint(10, 140)):
        ms = list(b.legal_moves)
        if not ms:
            break
        caps = [m for m in ms if b.piece_at(m.to_square) or m.drop_piece_type]
        b.push(random.choice(caps) if caps and random.random() < 0.6 else random.choice(ms))
        if i > 8 and random.random() < 0.2 and list(b.legal_moves):
            out.append({"sfen": b.sfen(), "moves": sorted(x.usi() for x in b.legal_moves), "check": b.is_check()})
json.dump(out, open("cases.json", "w"))
print(len(out))
