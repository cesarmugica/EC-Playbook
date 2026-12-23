"""Genera src/web/formaciones.json: el banco de formaciones de EC-Playbook.
Cada jugador: [posición, yardas respecto a la línea de golpeo (− = lado ofensivo, + = lado defensivo), yardas a lo ancho desde el balón (− izquierda)].
Son las formaciones estándar del futbol americano (las que usan los equipos de la NFL y del colegial)."""
import json
from pathlib import Path

L = 0.8  # en la línea
OFF = 1.8  # un paso atrás de la línea (receptor «off»)
OL = [["C", -L, 0], ["G", -L, -1.4], ["G", -L, 1.4], ["T", -L, -2.8], ["T", -L, 2.8]]
QB_C, QB_G, QB_P = ["QB", -1.8, 0], ["QB", -5, 0], ["QB", -4, 0]


def o(*extra, qb=QB_C):
    return OL + [qb] + [list(e) for e in extra]


TE_R, TE_L = ["TE", -L, 4.3], ["TE", -L, -4.3]
WING_R, WING_L = ["H", -OFF, 5.4], ["H", -OFF, -5.4]
X_L, Z_R = ["WR", -L, -17], ["WR", -OFF, 16]
X_R = ["WR", -L, 17]
SL_L, SL_R = ["WR", -OFF, -10], ["WR", -OFF, 10]

OFFENSE = [
    ("Formación I", "I-Form Pro", o(TE_R, X_L, Z_R, ["FB", -4.5, 0], ["RB", -7, 0])),
    ("Formación I", "I-Form Twins", o(TE_R, X_L, ["WR", -OFF, -11], ["FB", -4.5, 0], ["RB", -7, 0])),
    ("Formación I", "I-Form Slot", o(X_L, SL_R, ["WR", -L, 17], ["FB", -4.5, 0], ["RB", -7, 0])),
    ("Formación I", "I-Form Tight (2 TE)", o(TE_R, TE_L, Z_R, ["FB", -4.5, 0], ["RB", -7, 0])),
    ("Formación I", "Offset I fuerte", o(TE_R, X_L, Z_R, ["FB", -4.5, 1.6], ["RB", -7, 0])),
    ("Formación I", "Offset I débil", o(TE_R, X_L, Z_R, ["FB", -4.5, -1.6], ["RB", -7, 0])),
    ("Formación I", "Power I (3 corredores)", o(TE_R, X_L, ["FB", -4.5, 0], ["HB", -4.5, 1.8], ["RB", -7, 0])),
    ("Pro Set", "Pro Set (backs divididos)", o(TE_R, X_L, Z_R, ["HB", -5, -2], ["FB", -5, 2])),
    ("Pro Set", "Pro Set Strong", o(TE_R, X_L, Z_R, ["HB", -5, 0.5], ["FB", -5, 3.2])),
    ("Pro Set", "Pro Set Weak", o(TE_R, X_L, Z_R, ["HB", -5, -3.2], ["FB", -5, -0.5])),
    ("Singleback", "Singleback Ace (2 TE)", o(TE_R, TE_L, X_L, X_R, ["RB", -6.5, 0])),
    ("Singleback", "Singleback Doubles", o(TE_R, X_L, SL_L, Z_R, ["RB", -6.5, 0])),
    ("Singleback", "Singleback Trips", o(TE_L, ["WR", -L, 18], ["WR", -OFF, 12], ["WR", -OFF, 8], ["RB", -6.5, 0])),
    ("Singleback", "Singleback Bunch", o(TE_L, ["WR", -L, 8], ["WR", -2.6, 9.2], ["WR", -OFF, 10.4], ["RB", -6.5, 0])),
    ("Singleback", "Singleback Wing", o(TE_R, WING_R, X_L, ["WR", -L, 17], ["RB", -6.5, 0])),
    ("Singleback", "Singleback Jumbo (3 TE)", o(TE_R, TE_L, WING_R, X_L, ["RB", -6.5, 0])),
    ("Singleback", "Singleback 4 abiertos", o(X_L, SL_L, SL_R, ["WR", -L, 17], ["RB", -6.5, 0])),
    ("Shotgun", "Shotgun Doubles (2×2)", o(TE_R, X_L, SL_L, Z_R, ["RB", -5, 1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Trips", o(["WR", -L, -18], ["WR", -L, 18], ["WR", -OFF, 12], ["WR", -OFF, 8], ["RB", -5, -1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Trey (TE + 2 WR)", o(TE_R, ["WR", -OFF, 9], ["WR", -L, 17], X_L, ["RB", -5, -1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Bunch", o(X_L, ["WR", -L, 8], ["WR", -2.6, 9.2], ["WR", -OFF, 10.4], ["RB", -5, -1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Trips TE", o(TE_R, X_L, ["WR", -OFF, 10], ["WR", -L, 17], ["RB", -5, -1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Empty (5 abiertos)", o(["WR", -L, -18], ["WR", -OFF, -11], ["WR", -OFF, -6.5], ["WR", -OFF, 10], ["WR", -L, 18], qb=QB_G)),
    ("Shotgun", "Shotgun Empty Trips", o(["WR", -L, -18], ["WR", -OFF, -10], ["WR", -OFF, 7], ["WR", -OFF, 12], ["WR", -L, 18], qb=QB_G)),
    ("Shotgun", "Shotgun 2 corredores", o(X_L, SL_R, ["WR", -L, 17], ["RB", -5, -1.8], ["RB", -5, 1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Wing (Y-off)", o(WING_R, X_L, SL_L, ["WR", -L, 17], ["RB", -5, -1.8], qb=QB_G)),
    ("Shotgun", "Shotgun Spread 4×1", o(["WR", -L, -18], ["WR", -L, 18], ["WR", -OFF, 13], ["WR", -OFF, 9], ["WR", -OFF, 5.5], qb=QB_G)),
    ("Pistol", "Pistol Doubles", o(TE_R, X_L, SL_L, Z_R, ["RB", -7, 0], qb=QB_P)),
    ("Pistol", "Pistol Ace (2 TE)", o(TE_R, TE_L, X_L, X_R, ["RB", -7, 0], qb=QB_P)),
    ("Pistol", "Pistol Strong (FB)", o(TE_R, X_L, Z_R, ["FB", -4.2, 2], ["RB", -7, 0], qb=QB_P)),
    ("Pistol", "Pistol Trips", o(["WR", -L, -18], ["WR", -L, 18], ["WR", -OFF, 12], ["WR", -OFF, 8], ["RB", -7, 0], qb=QB_P)),
    ("Especiales ofensivas", "Wildcat", o(TE_R, X_L, Z_R, ["QB", -OFF, -10], ["RB", -5, 0], qb=["RB", -5, 1.5])),
    ("Especiales ofensivas", "Wing-T", o(TE_R, X_L, ["WB", -OFF, 5.4], ["FB", -4.5, 0], ["HB", -4.5, -2.8])),
    ("Especiales ofensivas", "Goal Line (3 TE, 2 corredores)", o(TE_R, TE_L, WING_R, ["FB", -4.5, 0], ["RB", -7, 0])),
    ("Especiales ofensivas", "Victoria (hincarse)", o(TE_R, TE_L, ["RB", -3.5, -2], ["RB", -3.5, 2], ["RB", -9, 0])),
    ("Especiales ofensivas", "Wishbone", o(TE_R, X_L, ["FB", -4.5, 0], ["HB", -6, -2], ["HB", -6, 2])),
]

DL4 = [["DE", L, -3.8], ["DT", L, -1], ["DT", L, 1.2], ["DE", L, 3.8]]
CB = [["CB", 7, -17], ["CB", 7, 16]]


def d(*players):
    return [list(p) for p in players]


DEFENSE = [
    ("4-3", "4-3 Base", d(*DL4, ["LB", 5, -4], ["MLB", 5, 0], ["LB", 5, 4], *CB, ["S", 12, -7], ["S", 12, 7])),
    ("4-3", "4-3 Over", d(["DE", L, -3.2], ["DT", L, -0.6], ["DT", L, 2.2], ["DE", L, 5], ["LB", 4.5, -3.8], ["MLB", 5, 0.4], ["LB", 3.5, 4.6], *CB, ["S", 12, -7], ["S", 12, 7])),
    ("4-3", "4-3 Under", d(["DE", L, -5], ["DT", L, -2.2], ["DT", L, 0.6], ["DE", L, 3.2], ["LB", 3.5, -4.6], ["MLB", 5, -0.4], ["LB", 4.5, 3.8], *CB, ["S", 12, -7], ["S", 12, 7])),
    ("4-3", "Tampa 2", d(*DL4, ["LB", 5, -5], ["MLB", 6, 0], ["LB", 5, 5], ["CB", 5, -16], ["CB", 5, 15], ["S", 13, -11], ["S", 13, 11])),
    ("3-4", "3-4 Base", d(["DE", L, -2.6], ["NT", L, 0], ["DE", L, 2.6], ["OLB", 1.5, -5.4], ["ILB", 5, -1.8], ["ILB", 5, 1.8], ["OLB", 1.5, 5.4], *CB, ["S", 12, -7], ["S", 12, 7])),
    ("3-4", "3-4 Okie", d(["DE", L, -3.6], ["NT", L, 0], ["DE", L, 3.6], ["OLB", 1.5, -6], ["ILB", 4.5, -2.4], ["ILB", 4.5, 2.4], ["OLB", 1.5, 6], *CB, ["S", 11, -6], ["S", 14, 4])),
    ("3-4", "3-4 Over (Eagle)", d(["DE", L, -2.2], ["NT", L, 0.8], ["DE", L, 3.4], ["OLB", 1.5, -5], ["ILB", 4.5, -1.5], ["ILB", 4.5, 2.5], ["OLB", 1.5, 6], *CB, ["S", 12, -7], ["S", 12, 7])),
    ("Sub (nickel / dime)", "Nickel 4-2-5", d(*DL4, ["LB", 5, -2.5], ["LB", 5, 2.5], *CB, ["NB", 5, 9], ["S", 12, -7], ["S", 12, 7])),
    ("Sub (nickel / dime)", "Nickel 3-3-5 (Stack)", d(["DE", L, -2.6], ["NT", L, 0], ["DE", L, 2.6], ["LB", 4.5, -2.6], ["MLB", 4.5, 0], ["LB", 4.5, 2.6], *CB, ["NB", 5, 9], ["S", 12, -7], ["S", 12, 7])),
    ("Sub (nickel / dime)", "Nickel 2-4-5", d(["DT", L, -1.2], ["DT", L, 1.2], ["OLB", 1.5, -4.5], ["LB", 5, -2], ["LB", 5, 2], ["OLB", 1.5, 4.5], *CB, ["NB", 5, 9], ["S", 12, -7], ["S", 12, 7])),
    ("Sub (nickel / dime)", "Dime 4-1-6", d(*DL4, ["MLB", 5, 0], *CB, ["NB", 5, -9], ["DB", 5, 9], ["S", 12, -7], ["S", 12, 7])),
    ("Sub (nickel / dime)", "Quarter 3-1-7", d(["DE", L, -2.6], ["NT", L, 0], ["DE", L, 2.6], ["LB", 6, 0], *CB, ["NB", 6, -9], ["DB", 6, 9], ["DB", 14, 0], ["S", 12, -8], ["S", 12, 8])),
    ("Coberturas", "Cover 0 (todos al blitz, hombre a hombre)", d(*DL4, ["LB", 2, -4], ["LB", 2, 0], ["LB", 2, 4], ["CB", 1.5, -17], ["CB", 1.5, 16], ["S", 4, -8], ["S", 4, 8])),
    ("Coberturas", "Cover 1 (un safety profundo)", d(*DL4, ["LB", 5, -4], ["MLB", 5, 0], ["LB", 5, 4], ["CB", 2, -17], ["CB", 2, 16], ["S", 6, 6], ["FS", 15, 0])),
    ("Coberturas", "Cover 2", d(*DL4, ["LB", 5, -4], ["MLB", 5, 0], ["LB", 5, 4], ["CB", 5, -16], ["CB", 5, 15], ["S", 13, -11], ["S", 13, 11])),
    ("Coberturas", "Cover 3", d(*DL4, ["LB", 5, -4], ["MLB", 5, 0], ["LB", 5, 4], ["CB", 8, -17], ["CB", 8, 16], ["SS", 7, 7], ["FS", 14, 0])),
    ("Coberturas", "Cover 4 (Quarters)", d(*DL4, ["LB", 5, -4], ["MLB", 5, 0], ["LB", 5, 4], ["CB", 8, -16], ["CB", 8, 15], ["S", 11, -8], ["S", 11, 8])),
    ("Coberturas", "Cover 6", d(*DL4, ["LB", 5, -4], ["MLB", 5, 0], ["LB", 5, 4], ["CB", 5, -16], ["CB", 8, 15], ["S", 13, -11], ["S", 11, 8])),
    ("Especiales defensivas", "46 Bear", d(["DE", L, -4.5], ["DT", L, -1.4], ["NT", L, 0], ["DT", L, 1.4], ["LB", 1.5, 4.5], ["LB", 1.5, 6.2], ["MLB", 4.5, -1.5], ["SS", 4.5, 2.5], *CB, ["FS", 13, 0])),
    ("Especiales defensivas", "4-4 Split", d(*DL4, ["OLB", 3.5, -6], ["ILB", 4.5, -2], ["ILB", 4.5, 2], ["OLB", 3.5, 6], *CB, ["FS", 13, 0])),
    ("Especiales defensivas", "5-2", d(["DE", L, -4.2], ["DT", L, -2], ["NT", L, 0], ["DT", L, 2], ["DE", L, 4.2], ["LB", 4.5, -2.5], ["LB", 4.5, 2.5], *CB, ["S", 11, -7], ["S", 11, 7])),
    ("Especiales defensivas", "Goal Line 6-2", d(["DE", L, -5], ["DT", L, -3], ["DT", L, -1], ["DT", L, 1], ["DT", L, 3], ["DE", L, 5], ["LB", 3, -2.5], ["LB", 3, 2.5], ["CB", 2, -10], ["CB", 2, 10], ["S", 5, 0])),
    ("Especiales defensivas", "Prevent", d(["DE", L, -3.6], ["NT", L, 0], ["DE", L, 3.6], ["LB", 8, -6], ["LB", 8, 6], ["CB", 10, -17], ["CB", 10, 16], ["DB", 12, -6], ["DB", 12, 6], ["S", 20, -8], ["S", 20, 8])),
]

KICK = [
    ("Equipos especiales", "Patada inicial (kickoff)", "o", [["K", -6, 0]] + [["", -1, x] for x in (-24, -19, -14, -9, -4, 4, 9, 14, 19, 24)]),
    ("Equipos especiales", "Regreso de kickoff", "d", [["KR", 40, -3], ["KR", 40, 3], ["", 10, -15], ["", 10, -6], ["", 10, 6], ["", 10, 15], ["", 22, -12], ["", 22, -4], ["", 22, 4], ["", 22, 12], ["", 30, 0]]),
    ("Equipos especiales", "Despeje (punt)", "o", [["LS", -L, 0], ["", -L, -1.4], ["", -L, 1.4], ["", -L, -2.8], ["", -L, 2.8], ["W", -2, -4.2], ["W", -2, 4.2], ["PP", -5.5, -1.4], ["G", -L, -20], ["G", -L, 20], ["P", -14, 0]]),
    ("Equipos especiales", "Regreso de despeje", "d", [["PR", 40, 0], ["", L, -2], ["", L, 0], ["", L, 2], ["", L, -4.5], ["", L, 4.5], ["V", L, -20], ["V", L, -18], ["V", L, 18], ["V", L, 20], ["", 6, 0]]),
    ("Equipos especiales", "Gol de campo / punto extra", "o", [["LS", -L, 0], ["", -L, -1.4], ["", -L, 1.4], ["", -L, -2.8], ["", -L, 2.8], ["", -L, -4.2], ["", -L, 4.2], ["W", -1.6, -5.4], ["W", -1.6, 5.4], ["H", -7, 0.5], ["K", -9.5, -1.5]]),
    ("Equipos especiales", "Bloqueo de gol de campo", "d", [["", L, -5], ["", L, -3], ["", L, -1], ["", L, 1], ["", L, 3], ["", L, 5], ["", L, -7], ["", L, 7], ["", 2.5, -2], ["", 2.5, 2], ["", 6, 0]]),
]

SPREAD = 1.6  # en el diagrama, los de cerca del balón van más separados (si no, se encimarían los círculos)


def spread(a):
    return round(a * SPREAD, 2) if abs(a) <= 7 else a


out = []
for group, name, players in OFFENSE:
    assert len(players) == 11, name
    out.append({"id": "o-" + str(len(out)), "group": group, "name": name, "side": "o", "players": [[p[0], -abs(p[1]) if p[1] else 0, spread(p[2]), "o"] for p in players]})
for group, name, players in DEFENSE:
    assert len(players) == 11, name
    out.append({"id": "d-" + str(len(out)), "group": group, "name": name, "side": "d", "players": [[p[0], abs(p[1]), spread(p[2]), "d"] for p in players]})
for group, name, side, players in KICK:
    assert len(players) == 11, name
    out.append({"id": "k-" + str(len(out)), "group": group, "name": name, "side": side, "players": [[p[0], p[1], spread(p[2]), side] for p in players]})
path = Path(__file__).resolve().parents[1] / "src" / "web" / "formaciones.json"
path.write_text(json.dumps(out, ensure_ascii=False, indent=0), encoding="utf-8")
print(len(out), "formaciones →", path)
