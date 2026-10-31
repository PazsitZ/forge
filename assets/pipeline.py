#!/usr/bin/env python3
"""Generate the animated Forge pipeline diagram.

Emits two files that differ only in palette:

    assets/pipeline-light.svg
    assets/pipeline-dark.svg

They are switched in README.md by a <picture> element on
(prefers-color-scheme: dark). Edit this script, never the SVGs --
regenerate with:

    python3 assets/pipeline.py

Animation is pure CSS keyframes on a 16s loop. GitHub strips <script>
from SVGs it serves, so nothing here may depend on JavaScript.
"""

from pathlib import Path

# ---------------------------------------------------------------- timing

CYCLE = 20.0          # seconds per loop -- the only knob for overall speed
REF = 16.0            # the stage table below is written against this reference
RESET = 97.5          # % at which everything eases back to its idle state


def p(t):
    """Reference seconds -> keyframe percentage.

    Stage timings stay in REF seconds, so changing CYCLE stretches or
    compresses the whole run uniformly instead of desynchronising it.
    """
    return round(max(0.0, min(t, REF)) / REF * 100, 3)


# ---------------------------------------------------------------- palettes

LIGHT = {
    "box": "#FFF7ED",
    "stroke": "#FDBA74",
    "accent": "#F97316",
    "passed": "#7C2D12",
    "passed_stroke": "#9A3412",
    "label": "#1C1917",
    "label_passed": "#FDBA74",
    "sub": "#78716C",
    "sub_passed": "#EA9A6B",
    "pipe": "#E7E5E4",
    "flow": "#F97316",
    "icon": "#EA580C",
    "icon_soft": "#FDBA74",
    "gate_box": "#FEF2F2",
    "gate_stroke": "#FCA5A5",
    "gate_accent": "#DC2626",
    "gate_passed": "#7F1D1D",
    "done_box": "#F0FDF4",
    "done_stroke": "#A7F3D0",
    "done_fill": "#166534",
    "done_accent": "#16A34A",
    "done_label": "#DCFCE7",
}

DARK = dict(
    LIGHT,
    box="#292524",
    stroke="#7C2D12",
    accent="#FB923C",
    passed="#431407",
    passed_stroke="#7C2D12",
    label="#F5F5F4",
    label_passed="#FDBA74",
    sub="#A8A29E",
    sub_passed="#C2825F",
    pipe="#44403C",
    flow="#FB923C",
    icon="#FB923C",
    icon_soft="#C2410C",
    gate_box="#2A1717",
    gate_stroke="#7F1D1D",
    gate_accent="#F87171",
    gate_passed="#4C1616",
    done_box="#15241C",
    done_stroke="#14532D",
    done_fill="#14532D",
    done_accent="#4ADE80",
    done_label="#BBF7D0",
)

# ---------------------------------------------------------------- geometry

W, H = 1280, 350
ROW_Y, ROW_H = 206, 92          # agent boxes
GATE_Y, GATE_H = 190, 124       # gate bars are taller than the row
MID = ROW_Y + ROW_H / 2         # 252 -- pipe centre line
ICON = 1.4                      # icons are drawn 32x32, shown at 45px

# id, kind, x, y, w, h, label, sublabel, active window, icon
NODES = [
    ("designdoc", "opt",   20,   66, 140,  68, "/design-doc", "optional",         (0.20,  1.30), "compass"),
    ("intake",    "src",   20, ROW_Y, 140, ROW_H, "/forge",   "idea or plan doc", (1.60,  2.20), None),
    ("planner",   "agent", 194, ROW_Y, 124, ROW_H, "planner",  "plan.md",          (2.60,  3.90), "note"),
    ("gate1",     "gate",  352, GATE_Y, 46, GATE_H, "approval gate", None,        (4.30,  5.80), "hand"),
    ("coder",     "agent", 432, ROW_Y, 124, ROW_H, "coder",    "no test files",    (6.20,  7.50), "keyboard"),
    ("qa",        "agent", 590, ROW_Y, 138, ROW_H, "qa-reviewer", "review-findings", (7.90, 9.20), "magnifier"),
    ("gate2",     "gate",  762, GATE_Y, 46, GATE_H, "approval gate", None,        (9.60, 11.10), "hand"),
    ("test",      "agent", 842, ROW_Y, 132, ROW_H, "test-writer", "writes + runs", (11.50, 12.80), "stamp"),
    ("docs",      "agent", 1008, ROW_Y, 132, ROW_H, "docs-writer", "changelog + docs", (13.20, 14.50), "folder"),
    ("done",      "done",  1174, ROW_Y, 84, ROW_H, "done",     None,               (14.90, 15.50), None),
]

BY_ID = {n[0]: n for n in NODES}
ROW = [n for n in NODES if n[0] != "designdoc"]

# ---------------------------------------------------------------- css utils

css = []


def kf(name, stops):
    """stops: list of (positions, declarations).

    Offsets must be non-decreasing across the whole block. A stop that
    overshoots -- typically a stage whose passed state lands after RESET --
    silently reorders in CSS and plays wrong, so fail here instead.
    """
    offsets = [float(o.rstrip("%")) for pos, _ in stops for o in pos.split(",")]
    if offsets != sorted(offsets):
        raise ValueError("@keyframes %s has out-of-order offsets: %s" % (name, offsets))
    body = "".join("%s{%s}" % (pos, dec) for pos, dec in stops)
    css.append("@keyframes %s{%s}" % (name, body))


def rule(sel, dec):
    css.append("%s{%s}" % (sel, dec))


def anim(sel, name, easing="linear"):
    rule(sel, "animation:%s %ss %s infinite" % (name, CYCLE, easing))


# ---------------------------------------------------------------- icons
# Every icon is drawn in a local 32x32 box. The wrapper <g> positions it so
# its bottom edge sits just above the top edge of its node; the inner .icon
# group carries the pop-up animation (rise + magnify + settle + retract).

def icon_compass(nid, s, e):
    """design-doc -- a drafting compass drawing its arc."""
    kf("draw-%s" % nid, [
        ("0%%,%s%%" % p(s + 0.45), "stroke-dashoffset:1"),
        ("%s%%,100%%" % p(s + 1.05), "stroke-dashoffset:0"),
    ])
    anim("#draw-%s" % nid, "draw-%s" % nid, "ease-out")
    return (
        '<path id="draw-%s" class="ln dash" pathLength="1" d="M5.5,24.5 A18,18 0 0 0 26.5,24.5"/>'
        '<path class="ln" d="M16,8.5 L7.5,25"/>'
        '<path class="ln" d="M16,8.5 L24.5,25"/>'
        '<circle class="fl" cx="16" cy="5.5" r="2.6"/>' % nid
    )


def icon_note(nid, s, e):
    """planner -- a sheet being written on with a pen."""
    kf("draw-%s" % nid, [
        ("0%%,%s%%" % p(s + 0.35), "stroke-dashoffset:1"),
        ("%s%%,100%%" % p(s + 0.95), "stroke-dashoffset:0"),
    ])
    kf("pen-%s" % nid, [
        ("0%%,%s%%" % p(s + 0.35), "transform:translate(-5px,2.5px)"),
        ("%s%%" % p(s + 0.65), "transform:translate(-2px,1px)"),
        ("%s%%,100%%" % p(s + 0.95), "transform:translate(0,0)"),
    ])
    anim("#draw-%s" % nid, "draw-%s" % nid, "linear")
    anim("#pen-%s" % nid, "pen-%s" % nid, "linear")
    return (
        '<rect class="ln" x="5" y="4" width="17" height="24" rx="2.5"/>'
        '<path class="ln thin" d="M9,10.5 H18"/>'
        '<path class="ln thin" d="M9,15.5 H18"/>'
        '<path id="draw-%s" class="ln thin" pathLength="1" d="M9,20.5 H16"/>'
        '<g id="pen-%s">'
        '<path class="fl-soft" d="M20,24.5 L27,17.5 L30,20.5 L23,27.5 L19,28.5 Z"/>'
        '<path class="ln thin" d="M27,17.5 L30,20.5"/>'
        '</g>' % (nid, nid)
    )


def icon_keyboard(nid, s, e):
    """coder -- a hand tapping a keyboard."""
    taps = [s + 0.55, s + 0.85, s + 1.15]
    stops = [("0%%,%s%%" % p(s + 0.45), "transform:translateY(0)")]
    for t in taps:
        stops.append(("%s%%" % p(t), "transform:translateY(1.8px)"))
        stops.append(("%s%%" % p(t + 0.12), "transform:translateY(0)"))
    stops.append(("100%", "transform:translateY(0)"))
    kf("tap-%s" % nid, stops)
    anim("#tap-%s" % nid, "tap-%s" % nid, "ease-in-out")
    return (
        '<rect class="ln" x="2.5" y="21" width="27" height="8.5" rx="2.5"/>'
        '<path class="ln thin" d="M6.5,24.3 H10.5"/>'
        '<path class="ln thin" d="M14,24.3 H18"/>'
        '<path class="ln thin" d="M21.5,24.3 H25.5"/>'
        '<path class="ln thin" d="M10,27.3 H22"/>'
        # fingers and thumb first, palm last -- the opaque palm hides the joins
        '<g id="tap-%s">'
        '<rect class="fl-soft" x="11.2" y="14" width="2.9" height="6.6" rx="1.45"/>'
        '<rect class="fl-soft" x="14.9" y="14" width="2.9" height="7.2" rx="1.45"/>'
        '<rect class="fl-soft" x="18.6" y="14" width="2.9" height="7.2" rx="1.45"/>'
        '<rect class="fl-soft" x="22.3" y="14" width="2.9" height="6.6" rx="1.45"/>'
        '<rect class="fl-soft" x="4.8" y="12.6" width="7.2" height="3.3" rx="1.65" '
        'transform="rotate(-28 8.4 14.2)"/>'
        '<rect class="fl-soft" x="10" y="6.8" width="15.6" height="9.6" rx="4"/>'
        '</g>' % nid
    )


def icon_magnifier(nid, s, e):
    """qa-reviewer -- a magnifier sweeping over the work."""
    kf("sweep-%s" % nid, [
        ("0%%,%s%%" % p(s + 0.35), "transform:translate(0,0)"),
        ("%s%%" % p(s + 0.75), "transform:translate(4.5px,2px)"),
        ("%s%%" % p(s + 1.15), "transform:translate(-4.5px,-1.5px)"),
        ("%s%%,100%%" % p(s + 1.5), "transform:translate(0,0)"),
    ])
    anim("#sweep-%s" % nid, "sweep-%s" % nid, "ease-in-out")
    return (
        '<path class="ln thin" d="M4,27.5 H15"/>'
        '<path class="ln thin" d="M4,30.5 H19"/>'
        '<g id="sweep-%s">'
        '<circle class="ln" cx="14.5" cy="13" r="7.5"/>'
        '<path class="ln thick" d="M20,18.5 L26.5,25"/>'
        '<path class="ln thin" d="M11,10 A5,5 0 0 1 14.5,8.5"/>'
        '</g>' % nid
    )


def icon_stamp(nid, s, e):
    """test-writer -- a stamp pressed onto documents."""
    presses = [s + 0.5, s + 0.95]
    stops = [("0%%,%s%%" % p(s + 0.4), "transform:translateY(0)")]
    for t in presses:
        stops.append(("%s%%" % p(t), "transform:translateY(5.5px)"))
        stops.append(("%s%%" % p(t + 0.22), "transform:translateY(0)"))
    stops.append(("100%", "transform:translateY(0)"))
    kf("press-%s" % nid, stops)
    kf("mark-%s" % nid, [
        ("0%%,%s%%" % p(s + 0.5), "opacity:0"),
        ("%s%%,100%%" % p(s + 0.7), "opacity:1"),
    ])
    anim("#press-%s" % nid, "press-%s" % nid, "ease-in-out")
    anim("#mark-%s" % nid, "mark-%s" % nid, "linear")
    return (
        '<rect class="ln thin" x="4" y="20.5" width="24" height="9" rx="2"/>'
        '<circle id="mark-%s" class="fl-soft" cx="16" cy="25" r="3.6"/>'
        '<g id="press-%s">'
        '<rect class="fl" x="11.5" y="2" width="9" height="4.6" rx="2.3"/>'
        '<path class="ln thick" d="M16,6.6 V10"/>'
        '<path class="ln" d="M9,10 H23 L25.5,17 H6.5 Z"/>'
        '</g>' % (nid, nid)
    )


def icon_folder(nid, s, e):
    """docs-writer -- pages gathered into a folder."""
    for i, delay in enumerate((0.35, 0.7)):
        kf("sheet%d-%s" % (i, nid), [
            ("0%%,%s%%" % p(s + delay), "opacity:0;transform:translateY(-15px)"),
            ("%s%%" % p(s + delay + 0.15), "opacity:1;transform:translateY(-10px)"),
            ("%s%%,100%%" % p(s + delay + 0.55), "opacity:1;transform:translateY(0)"),
        ])
        anim("#sheet%d-%s" % (i, nid), "sheet%d-%s" % (i, nid), "ease-out")
    return (
        '<path class="ln" d="M3.5,28 V9.5 H12.5 l3,3 H28.5 V28 Z"/>'
        '<g id="sheet0-%s"><rect class="fl-soft" x="8.5" y="6" width="9.5" height="13" rx="1.5"/></g>'
        '<g id="sheet1-%s"><rect class="fl-soft" x="15" y="8" width="9.5" height="13" rx="1.5"/></g>'
        '<path class="fl-bg" d="M3.5,16.5 H28.5 V28 H3.5 Z"/>' % (nid, nid)
    )


def icon_hand(nid, s, e):
    """approval gate -- an open palm held out."""
    return (
        '<path class="ln" d="M9,17.5 h14 v6 a7,7 0 0 1 -14,0 Z"/>'
        '<path class="ln thick" d="M11.5,17.5 V10"/>'
        '<path class="ln thick" d="M15,17.5 V7.5"/>'
        '<path class="ln thick" d="M18.5,17.5 V7.5"/>'
        '<path class="ln thick" d="M22,17.5 V10.5"/>'
        '<path class="ln thick" d="M9.5,19 L6,22"/>'
    )


ICONS = {
    "compass": icon_compass,
    "note": icon_note,
    "keyboard": icon_keyboard,
    "magnifier": icon_magnifier,
    "stamp": icon_stamp,
    "folder": icon_folder,
    "hand": icon_hand,
}

# ---------------------------------------------------------------- builders

body = []


def build_pipes():
    """Base pipe + ember flow overlay + arrowhead for every transition."""
    segs = []

    # design-doc drops into the /forge intake
    dd = BY_ID["designdoc"]
    cx = dd[2] + dd[4] / 2
    segs.append((
        "p0",
        "M%s,%s V%s" % (cx, dd[3] + dd[5] + 4, ROW_Y - 11),
        "%s,%s %s,%s %s,%s" % (cx, ROW_Y - 1, cx - 6.5, ROW_Y - 13, cx + 6.5, ROW_Y - 13),
        (BY_ID["designdoc"][8][1] - 0.15, BY_ID["intake"][8][0] + 0.05),
        True,
    ))

    for i in range(len(ROW) - 1):
        a, b = ROW[i], ROW[i + 1]
        x1 = a[2] + a[4] + 4
        x2 = b[2] - 12
        segs.append((
            "p%d" % (i + 1),
            "M%s,%s H%s" % (x1, MID, x2),
            "%s,%s %s,%s %s,%s" % (b[2] - 2, MID, b[2] - 14, MID - 6.5, b[2] - 14, MID + 6.5),
            (a[8][1] - 0.15, b[8][0] + 0.05),
            False,
        ))

    for pid, d, head, (fs, fe), _vert in segs:
        body.append('<path class="pipe" d="%s"/>' % d)
        body.append('<polygon class="pipe-head" points="%s"/>' % head)
        body.append('<path id="flow-%s" class="flow" pathLength="1" d="%s"/>' % (pid, d))
        body.append('<polygon id="head-%s" class="flow-head" points="%s"/>' % (pid, head))

        kf("flow-%s" % pid, [
            ("0%%,%s%%" % p(fs), "stroke-dashoffset:1;opacity:1"),
            ("%s%%,%s%%" % (p(fe), RESET), "stroke-dashoffset:0;opacity:1"),
            ("99%", "stroke-dashoffset:0;opacity:0"),
            ("99.01%,100%", "stroke-dashoffset:1;opacity:0"),
        ])
        kf("head-%s" % pid, [
            ("0%%,%s%%" % p(fe - 0.1), "opacity:0"),
            ("%s%%,%s%%" % (p(fe + 0.05), RESET), "opacity:1"),
            ("99%,100%", "opacity:0"),
        ])
        anim("#flow-%s" % pid, "flow-%s" % pid, "ease-in-out")
        anim("#head-%s" % pid, "head-%s" % pid, "linear")


def build_node(node):
    nid, kind, x, y, w, h, label, sub, (s, e), icon = node
    cx = x + w / 2
    gate = kind == "gate"
    done = kind == "done"

    # --- box: idle -> active -> passed (stays dark) -> reset
    if gate:
        idle_f, idle_s, act_s, pass_f, pass_s = (
            "var(--gate-box)", "var(--gate-stroke)", "var(--gate-accent)",
            "var(--gate-passed)", "var(--gate-accent)")
    elif done:
        idle_f, idle_s, act_s, pass_f, pass_s = (
            "var(--done-box)", "var(--done-stroke)", "var(--done-accent)",
            "var(--done-fill)", "var(--done-accent)")
    else:
        idle_f, idle_s, act_s, pass_f, pass_s = (
            "var(--box)", "var(--stroke)", "var(--accent)",
            "var(--passed)", "var(--passed-stroke)")

    # "done" is terminal: it lights on arrival and holds to the reset, rather
    # than passing through an active state into a darkened one.
    if done:
        stops = [
            ("0%%,%s%%" % p(s - 0.15), "fill:%s;stroke:%s;stroke-width:2.5" % (idle_f, idle_s)),
            ("%s%%,%s%%" % (p(s + 0.3), RESET), "fill:%s;stroke:%s;stroke-width:4" % (pass_f, pass_s)),
            ("100%", "fill:%s;stroke:%s;stroke-width:2.5" % (idle_f, idle_s)),
        ]
    else:
        stops = [
            ("0%%,%s%%" % p(s - 0.15), "fill:%s;stroke:%s;stroke-width:2.5" % (idle_f, idle_s)),
            ("%s%%,%s%%" % (p(s + 0.2), p(e - 0.1)), "fill:%s;stroke:%s;stroke-width:4" % (idle_f, act_s)),
            ("%s%%,%s%%" % (p(e + 0.45), RESET), "fill:%s;stroke:%s;stroke-width:2.5" % (pass_f, pass_s)),
            ("100%", "fill:%s;stroke:%s;stroke-width:2.5" % (idle_f, idle_s)),
        ]
    kf("box-%s" % nid, stops)
    anim("#box-%s" % nid, "box-%s" % nid, "ease-in-out")

    cls = "box" + {"opt": " opt", "gate": " gate", "done": " done"}.get(kind, "")
    body.append('<rect id="box-%s" class="%s" x="%s" y="%s" width="%s" height="%s" rx="16"/>'
                % (nid, cls, x, y, w, h))

    # --- labels. A gate is captioned below its bar and turns red the moment
    # it stops the run; every other label darkens with its box once passed.
    if gate:
        body.append('<text id="lbl-%s" class="glab" x="%s" y="%s">%s</text>'
                    % (nid, cx, y + h + 22, label))
        kf("lbl-%s" % nid, [
            ("0%%,%s%%" % p(s - 0.15), "fill:var(--sub)"),
            ("%s%%,%s%%" % (p(s + 0.2), RESET), "fill:var(--gate-accent)"),
            ("100%", "fill:var(--sub)"),
        ])
    else:
        lab_pass = "var(--done-label)" if done else "var(--label-passed)"
        # the done chip carries a check above its label, so its text sits lower
        base_y = y + h / 2 + (22 if done else 4 if sub else 7)
        body.append('<text id="lbl-%s" class="lab" x="%s" y="%s">%s</text>' % (nid, cx, base_y, label))
        if sub:
            body.append('<text id="sub-%s" class="sub" x="%s" y="%s">%s</text>' % (nid, cx, base_y + 22, sub))
        turn = (p(s + 0.3), p(s - 0.15)) if done else (p(e + 0.45), p(e - 0.1))
        kf("lbl-%s" % nid, [
            ("0%%,%s%%" % turn[1], "fill:var(--label)"),
            ("%s%%,%s%%" % (turn[0], RESET), "fill:%s" % lab_pass),
            ("100%", "fill:var(--label)"),
        ])
    anim("#lbl-%s" % nid, "lbl-%s" % nid, "ease-in-out")

    if sub:
        kf("sub-%s" % nid, [
            ("0%%,%s%%" % p(e - 0.1), "fill:var(--sub)"),
            ("%s%%,%s%%" % (p(e + 0.45), RESET), "fill:var(--sub-passed)"),
            ("100%", "fill:var(--sub)"),
        ])
        anim("#sub-%s" % nid, "sub-%s" % nid, "ease-in-out")

    # --- gate bar gets a pause glyph; done gets a check that draws itself
    if gate:
        body.append('<path class="pause" d="M%s,%s V%s M%s,%s V%s"/>'
                    % (cx - 6, y + h / 2 - 14, y + h / 2 + 14, cx + 6, y + h / 2 - 14, y + h / 2 + 14))
    if done:
        body.append('<path id="check-%s" class="check" pathLength="1" d="M%s,%s l8,8 l16,-17"/>'
                    % (nid, cx - 12, y + 26))
        kf("check-%s" % nid, [
            ("0%%,%s%%" % p(s), "stroke-dashoffset:1"),
            ("%s%%,%s%%" % (p(s + 0.45), RESET), "stroke-dashoffset:0"),
            ("100%", "stroke-dashoffset:1"),
        ])
        anim("#check-%s" % nid, "check-%s" % nid, "ease-out")

    # --- icon: rises out of the top edge, magnifies, settles, retracts
    if icon:
        slow = gate
        wrap_y = y - (32 * ICON + 6)
        body.append('<g transform="translate(%s,%s) scale(%s)">'
                    '<g id="icon-%s" class="icon %s">%s</g></g>'
                    % (round(cx - 16 * ICON, 2), round(wrap_y, 2), ICON,
                       nid, "gate-icon" if gate else "", ICONS[icon](nid, s, e)))

        up, settle = (0.55, 0.9) if slow else (0.3, 0.55)
        down = 0.45 if slow else 0.3
        kf("icon-%s" % nid, [
            ("0%%,%s%%" % p(s - 0.05), "opacity:0;transform:translateY(12px) scale(.45)"),
            ("%s%%" % p(s + up), "opacity:1;transform:translateY(-8px) scale(1.24)"),
            ("%s%%" % p(s + settle), "opacity:1;transform:translateY(0) scale(1.05)"),
            ("%s%%" % p(e - 0.05), "opacity:1;transform:translateY(0) scale(1.05)"),
            ("%s%%,100%%" % p(e + down), "opacity:0;transform:translateY(12px) scale(.45)"),
        ])
        anim("#icon-%s" % nid, "icon-%s" % nid, "cubic-bezier(.34,1.56,.64,1)")

    # --- gate: the road not taken (dashed, back) vs the road taken (solid, ahead)
    if gate:
        ay = y - 8
        body.append(
            '<g id="arrows-%s" class="gate-arrows">'
            '<g class="back">'
            '<path class="arc" d="M%s,%s A16,16 0 0 0 %s,%s"/>'
            '<polygon points="%s,%s %s,%s %s,%s"/>'
            '</g>'
            '<g class="fwd">'
            '<path class="arc" d="M%s,%s A16,16 0 0 1 %s,%s"/>'
            '<polygon points="%s,%s %s,%s %s,%s"/>'
            '</g>'
            '</g>' % (
                nid,
                cx - 26, ay, cx - 58, ay,
                cx - 58, ay + 8, cx - 64, ay - 3, cx - 52, ay - 3,
                cx + 26, ay, cx + 58, ay,
                cx + 58, ay + 8, cx + 52, ay - 3, cx + 64, ay - 3,
            ))
        kf("arrows-%s" % nid, [
            ("0%%,%s%%" % p(s + 0.35), "opacity:0"),
            ("%s%%,%s%%" % (p(s + 0.85), p(e - 0.15)), "opacity:1"),
            ("%s%%,100%%" % p(e + 0.25), "opacity:0"),
        ])
        anim("#arrows-%s" % nid, "arrows-%s" % nid, "ease-out")


# ---------------------------------------------------------------- assembly

def base_css():
    return [
        # idle colours live here, not only in the keyframes, so the diagram
        # still reads where CSS animation is unavailable or reduced
        ".box{fill:var(--box);stroke:var(--stroke);stroke-width:2.5}",
        ".box.gate{fill:var(--gate-box);stroke:var(--gate-stroke)}",
        ".box.done{fill:var(--done-box);stroke:var(--done-stroke)}",
        ".opt{stroke-dasharray:7 6}",
        ".pipe{stroke:var(--pipe);stroke-width:9;stroke-linecap:round;fill:none}",
        ".pipe-head{fill:var(--pipe)}",
        ".flow{stroke:var(--flow);stroke-width:6;stroke-linecap:round;fill:none;"
        "stroke-dasharray:1;stroke-dashoffset:1}",
        ".flow-head{fill:var(--flow);opacity:0}",
        ".pause{stroke:var(--gate-stroke);stroke-width:3;stroke-linecap:round;opacity:.55}",
        ".check{stroke:var(--done-accent);stroke-width:5;stroke-linecap:round;stroke-linejoin:round;"
        "fill:none;stroke-dasharray:1;stroke-dashoffset:1}",
        "text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;"
        "text-anchor:middle}",
        ".lab{font-size:19px;font-weight:600;fill:var(--label)}",
        ".sub{font-size:12.5px;font-weight:500;fill:var(--sub)}",
        ".glab{font-size:13px;font-weight:600;fill:var(--sub)}",
        ".icon{opacity:0;transform-box:fill-box;transform-origin:50% 100%}",
        ".icon .ln{fill:none;stroke:var(--icon);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
        ".icon .thin{stroke-width:1.6}",
        ".icon .thick{stroke-width:3}",
        ".icon .dash{stroke-dasharray:1;stroke-dashoffset:1}",
        ".icon .fl{fill:var(--icon);stroke:none}",
        ".icon .fl-soft{fill:var(--icon-soft);stroke:var(--icon);stroke-width:1.4}",
        # the folder's front panel hides the pages that slid in behind it
        ".icon .fl-bg{fill:var(--box);stroke:var(--icon);stroke-width:2;stroke-linejoin:round}",
        ".gate-icon .ln{stroke:var(--gate-accent)}",
        ".gate-arrows{opacity:0}",
        ".gate-arrows .arc{fill:none;stroke-width:2.6;stroke-linecap:round}",
        ".gate-arrows .back .arc{stroke:var(--sub);stroke-dasharray:5 4;opacity:.55}",
        ".gate-arrows .back polygon{fill:var(--sub);opacity:.55}",
        ".gate-arrows .fwd .arc{stroke:var(--accent)}",
        ".gate-arrows .fwd polygon{fill:var(--accent)}",
        "[id^=sheet]{transform-box:fill-box;transform-origin:50% 50%}",
    ]


REDUCED = (
    "@media (prefers-reduced-motion:reduce){"
    "*{animation:none!important}"
    ".icon{opacity:1}"
    ".flow{stroke-dashoffset:0}"
    ".flow-head{opacity:1}"
    ".gate-arrows{opacity:1}"
    ".check{stroke-dashoffset:0}"
    ".icon .dash{stroke-dashoffset:0}"
    "}"
)

ALT = ("Forge pipeline: an optional design-doc feeds /forge, then planner, an approval gate, "
       "coder, qa-reviewer, a second approval gate, test-writer and docs-writer, ending at done. "
       "Each stage lights up in turn and darkens once it has passed.")


def render(palette):
    css.clear()
    body.clear()
    css.extend(base_css())
    build_pipes()
    for node in NODES:
        build_node(node)
    css.append(REDUCED)

    variables = ";".join("--%s:%s" % (k.replace("_", "-"), v) for k, v in palette.items())

    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d" '
        'role="img" aria-labelledby="t d" font-size="16">\n'
        '<title id="t">Forge pipeline</title>\n'
        '<desc id="d">%s</desc>\n'
        '<style>\nsvg{%s}\n%s\n</style>\n%s\n</svg>\n'
        % (W, H, W, H, ALT, variables, "\n".join(css), "\n".join(body))
    )


def main():
    here = Path(__file__).resolve().parent
    for name, palette in (("light", LIGHT), ("dark", DARK)):
        out = here / ("pipeline-%s.svg" % name)
        out.write_text(render(palette), encoding="utf-8")
        print("%s  %.1f KB" % (out.name, out.stat().st_size / 1024))


if __name__ == "__main__":
    main()
