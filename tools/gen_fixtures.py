#!/usr/bin/env python3
"""Generate fake customer PO PDFs and fake vendor replies.

All names, codes and prices are invented. Output is deterministic.
Run: python3 tools/gen_fixtures.py
"""
import json
import os
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfgen import canvas
from reportlab.lib.utils import simpleSplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POS = os.path.join(ROOT, "fixtures", "pos")
REPLIES = os.path.join(ROOT, "fixtures", "replies")
os.makedirs(POS, exist_ok=True)
os.makedirs(REPLIES, exist_ok=True)

W, H = landscape(A4)
COLS = {  # left x (text) / right x (numbers)
    "sr": 28, "code": 52, "desc": 128, "hsn": 340, "date": 392,
    "qty_r": 478, "rate_r": 520, "amt_r": 575, "igst_r": 630, "total_r": 690,
}
FONT, FS = "Helvetica", 7.5
LEAD = 9


def money(v):
    return ("%.4f" % v).rstrip("0").rstrip(".") if v != int(v) else str(int(v))


def qty(v):
    return f"{v:,}"


def draw_header(c, po):
    c.setFont("Helvetica-Bold", 14)
    c.drawString(28, H - 36, "PURCHASE ORDER")
    c.setFont(FONT, 8)
    y = H - 52
    c.drawString(28, y, f"PO No: {po['no']}")
    c.drawString(560, y, f"Date: {po['date']}")
    c.setFont("Helvetica-Bold", 9)
    c.drawString(28, y - 14, "BIOTEST PHARMACEUTICALS LIMITED")
    c.setFont(FONT, 8)
    c.drawString(28, y - 25, "Plot 12, Demo Industrial Area, Sample City, State 000000")
    c.drawString(28, y - 36, "GSTIN- 00AAAAA0000A1Z0")
    c.drawString(28, y - 47, "Email- purchase@biotest.example.test")
    y -= 66
    c.setFont("Helvetica-Bold", 8)
    c.drawString(28, y, "Vendor Details-")
    c.drawString(430, y, "Delivery Details")
    c.setFont(FONT, 8)
    c.drawString(28, y - 12, "Company Name: DEMO PRINT AND PACK PRIVATE LIMITED")
    c.drawString(430, y - 12, "Company Name: BIOTEST PHARMACEUTICALS LIMITED")
    c.drawString(28, y - 24, "Contact Person: Test Owner")
    c.drawString(430, y - 24, "Main Address: Plot 12, Demo Industrial Area")
    if po.get("note"):
        c.setFont("Helvetica-Bold", 8)
        c.drawString(28, y - 40, po["note"])
    y -= 54
    c.setFont("Helvetica-Bold", 7.5)
    c.drawString(COLS["sr"], y, "Sr. No.")
    c.drawString(COLS["code"], y, "Item Code")
    c.drawString(COLS["desc"], y, "Item Description")
    c.drawString(COLS["hsn"], y, "HSN Code/ SAC")
    c.drawString(COLS["date"], y, "Delivery Date")
    for key, label in (("qty_r", "Qty"), ("rate_r", "Rate"), ("amt_r", "Amount"),
                       ("igst_r", "IGST(18%)"), ("total_r", "Total")):
        c.drawRightString(COLS[key], y, label)
    c.line(24, y - 4, W - 24, y - 4)
    return y - 12


def build_po(po):
    path = os.path.join(POS, f"{po['no']}.pdf")
    c = canvas.Canvas(path, pagesize=(W, H))
    c.setTitle(po["no"])
    y = draw_header(c, po)
    sub = 0.0
    for i, it in enumerate(po["items"], 1):
        lines = simpleSplit(it["desc"], FONT, FS, 205)
        rh = max(len(lines), 1) * LEAD + 6
        if y - rh < 70:
            c.showPage()
            y = H - 40
        mid = y - rh / 2 - 2.5
        top = y - 8
        c.setFont(FONT, FS)
        for k, ln in enumerate(lines):
            c.drawString(COLS["desc"], top - k * LEAD - (rh - 6 - len(lines) * LEAD) / 2, ln)
        c.drawString(COLS["sr"], mid, str(i))
        c.drawString(COLS["code"], mid, it["code"] + (f" {it['suffix']}" if it.get("suffix") else ""))
        c.drawString(COLS["hsn"], mid, "48211020" if it["code"].startswith("LAB") else "48191010")
        c.drawString(COLS["date"], mid, it.get("delivery", po["delivery"]))
        amount = round(it["qty"] * it["rate"], 2)
        igst = amount * 0.18
        sub += amount
        c.drawRightString(COLS["qty_r"], mid, qty(it["qty"]))
        c.drawRightString(COLS["rate_r"], mid, money(it["rate"]))
        c.drawRightString(COLS["amt_r"], mid, money(amount))
        c.drawRightString(COLS["igst_r"], mid, money(round(igst, 4)))
        c.drawRightString(COLS["total_r"], mid, money(round(amount + igst, 4)))
        y -= rh
    c.setFont(FONT, 8)
    c.drawString(28, y - 14, "Remarks, if any- Payment as per agreed terms.")
    c.drawRightString(W - 40, y - 14, f"Subtotal: {sub:.2f}")
    c.drawRightString(W - 40, y - 26, f"Total GST: {sub * 0.18:.2f}")
    c.drawRightString(W - 40, y - 38, f"Grand Total: {sub * 1.18:.2f}")
    c.showPage()
    c.setFont("Helvetica-Bold", 9)
    c.drawString(28, H - 40, "Terms & Conditions")
    c.setFont(FONT, 8)
    c.drawString(28, H - 56, "1. All goods must match the approved sample and artwork.")
    c.drawString(28, H - 68, "2. Delivery delays must be informed in writing in advance.")
    c.save()


def item(code, desc, q, rate, suffix=None, delivery=None):
    d = {"code": code, "desc": desc, "qty": q, "rate": rate}
    if suffix:
        d["suffix"] = suffix
    if delivery:
        d["delivery"] = delivery
    return d


PO_MIXED = {
    "no": "BTPO260001", "date": "01-Dec 2026", "delivery": "20-Dec-26",
    "items": [
        item("PIC9101", "PRT. CARTON ZENTRA 10 TABLETS (45X24X95)MM", 5700, 1.45),
        item("PIC9102", "PRT. CARTON VELORA SYRUP 100 ML (38X38X70)MM", 3700, 1.4),
        item("FPIC0901", "PRT. CARTON KALDORIN DROPS (40X30X80)MM (EXPORT)", 3700, 3.1),
        item("PIC9103", "PRT. INNER CARTON MEDARO OINTMENT 15GM (115X25X27)MM", 10700, 1.6),
        item("LAB6001", "PRT. SL. ZENTRA 10 TABLETS (L75 x W40) MM", 4200, 0.4),
        item("LAB6002", "PRT. STICKER LABEL VELORA SYRUP (70X30) MM", 9370, 0.3),
        item("LAB6003", "PRT. SL. KALDORIN DROPS (W30xH37) MM (FRONT)", 38400, 0.18),
    ],
}
PO_CARTON = {
    "no": "BTPO260002", "date": "02-Dec 2026", "delivery": "22-Dec-26",
    "items": [
        item("PIC9201", "PRT. CARTON NOVASPRAY NASAL SPRAY (32X30X110)MM", 2700, 1.3),
        item("PIC9202", "PRT. CARTON NOVASPRAY AZ NASAL SPRAY (32X30X110)MM", 2700, 1.3),
        item("PIC9203", "PRT. CARTON LUMIRO 400 (38X38X70)MM (BOTTOM PASTE LOCK)", 4033, 1.35),
        item("PIC9204", "PRT. CARTON LUMIRO 200 (38X38X70)MM", 4033, 1.35),
        item("APIC0801", "PRT.CTN.OPENDEAL MINT NASAL SPRAY (45X38X160)MM", 3700, 2.9),
        item("PTOC501", "PRT. OUTER CARTON ZENTRA 10 TABLETS (175X70X90)MM", 1400, 8.0),
    ],
}
labels = []
label_names = ["ARVEX", "BUDELA", "CORVIN", "DAZEN", "ELOXA", "FLUTEX", "GLYCOR", "HEPAVO",
               "IBRILO", "JUVENA", "KETOVA", "LUMEX", "MONTEX", "NASOFEN", "OXYRA", "PANTOX",
               "QUINEX", "RIVOLA", "SALVEX", "TIRONA", "UVALEX", "VITOLA"]
for n, name in enumerate(label_names):
    sizes = ["(L75 x W40) MM", "(70X30) MM", "(W30xH37) MM", "(114x30) MM"]
    labels.append(item(f"LAB{6100 + n}", f"PRT. STICKER LABEL {name} NASAL SPRAY 10 ML {sizes[n % 4]}",
                       2100 + 137 * n, [0.36, 0.25, 0.16][n % 3],
                       suffix="(FRONT)" if n % 7 == 0 else None))
PO_LABEL = {
    "no": "BTPO260003", "date": "03-Dec 2026", "delivery": "21-Dec-26",
    "note": "ALL REPEAT JOBS//MAKE SURE TO MATCH PREVIOUS SUPPLY",
    "items": labels,
}
PO_LATE = {
    "no": "BTPO260004", "date": "28-Nov 2026", "delivery": "10-Dec-26",
    "items": [
        item("PIC9301", "PRT. CARTON RELIVO GEL 20 GM (115X25X27)MM", 9755, 1.55),
        item("PIC9302", "PRT. CARTON RELIVO LOTION 50 ML (38X38X70)MM", 4586, 1.5),
        item("FPIC0902", "PRT. CARTON MELATIX PLUS (90X28X60) MM (UKRAINE)", 10700, 3.42),
        item("PIC9303", "PRT. CARTON DELTRAX LS CAPSULES (122X78X78) MM", 1700, 4.7),
    ],
}
PO_WRAP = {
    "no": "BTPO260005", "date": "07-Dec 2026", "delivery": "24-Dec-26",
    "items": [
        item("PIC9401", "PRT. CARTON BUDSOCARE-F 6/200 (38X38X70) MM 300 GSM/ITC SAPHIRE/DRIP OFF/UV/EMBOSSED/BSO", 4586, 1.3),
        item("LAB6201", "PRT. S.L OXYMETAZOLINE 0.025% NASAL SPRAY/DROP 10 ML (W30×H37) MM", 38400, 0.16, suffix="(FRONT)"),
        item("LAB6202", "PRT. S.L OXYMETAZOLINE 0.025% NASAL SPRAY/DROP 10 ML (W30×H37) MM", 38400, 0.16, suffix="(BACK)"),
        item("PIC9402", "PRT. CARTON KETOKUT SHAMPOO (55X100X40) MM", 5000, 2.1),
    ],
}
PO_NEW = {
    "no": "BTPO260006", "date": "14-Dec 2026", "delivery": "24-Dec-26",
    "items": [
        item("PIC8101", "PRT. CARTON AZITHRAL 500 TABLET (L112xW38xH64) MM", 6000, 1.6),
        item("PIC8102", "PRT. CARTON CEFIXIME 200 DT (L96xW30xH52) MM", 8000, 1.5),
        item("PIC8103", "PRT. INNER CARTON PANTOLIN 40 (L88xW28xH45) MM", 12000, 1.4),
        item("PIC8104", "PRT. CARTON MONTEKAST LC (L70xW26xH90) MM", 5000, 1.7),
        item("PIC8105", "PRT. CARTON OFLOX OZ (L101xW33xH58) MM", 7500, 1.55),
        item("FPIC3301", "PRT. CARTON ZINCOVIT SYRUP 200 ML (L52xW52xH140) MM", 4000, 2.9),
        item("APIC2210", "PRT. INNER CARTON DOLO FORTE (L120xW60xH50) MM", 9000, 3.4),
        item("PIC8109", "PRT. CARTON VITAMIN D3 60K (L64xW24xH80) MM", 6500, 1.8),
        item("LAB5101", "PRT. SL STICKER LABEL AZITHRAL (60X25) MM", 6000, 0.3),
        item("LAB5102", "PRT. SL STICKER LABEL CEFIXIME (60X25) MM", 8000, 0.25),
        item("LAB5103", "PRT. SL STICKER LABEL PANTOLIN (50X20) MM", 12000, 0.25),
        item("LAB5104", "PRT. SL STICKER LABEL ZINCOVIT (70X30) MM", 4000, 0.3),
    ],
}
PO_SECOND = {
    "no": "BTPO260007", "date": "15-Dec 2026", "delivery": "27-Dec-26",
    "items": [
        item("PIC8101", "PRT. CARTON AZITHRAL 500 TABLET (L112xW38xH64) MM", 9000, 1.6),
        item("PIC8104", "PRT. CARTON MONTEKAST LC (L70xW26xH90) MM", 6000, 1.7),
        item("PIC8201", "PRT. CARTON RABESEC 20 TABLET (L72xW28xH60) MM", 7000, 1.5),
        item("PIC8202", "PRT. INNER CARTON LIVOZEN 10 (L90xW30xH48) MM", 10000, 1.35),
        item("FPIC3302", "PRT. CARTON NEUROVIT SYRUP 100 ML (L48xW48xH120) MM", 3500, 2.8),
        item("LAB5101", "PRT. SL STICKER LABEL AZITHRAL (60X25) MM", 9000, 0.3),
        item("LAB5201", "PRT. SL STICKER LABEL RABESEC (55X22) MM", 7000, 0.28),
        item("LAB5202", "PRT. SL STICKER LABEL NEUROVIT (65X28) MM", 3500, 0.3),
    ],
}
ALL_POS = [PO_MIXED, PO_CARTON, PO_LABEL, PO_LATE, PO_WRAP, PO_NEW, PO_SECOND]


# ---- vendor replies --------------------------------------------------------
def html_reply(sender, subject, rows, intro="Dear Sir, our rates are below.", quoted=True):
    tr = "".join(
        f"<tr><td>{c}</td><td>{m}</td><td>{q}</td><td>{r}</td></tr>" for c, m, q, r in rows)
    body = (f"<div>{intro}</div><table border='1'><tr><th>Item Code</th><th>RM/PM Material</th>"
            f"<th>ORDER QTY</th><th>RATE</th></tr>{tr}</table><div>Regards</div>")
    if quoted:
        body += ("<div>On Tue, 8 Dec 2026 at 10:15, Demo Print and Pack &lt;owner@example.test&gt; wrote:"
                 "<blockquote><table><tr><th>Item Code</th><th>RM/PM Material</th><th>ORDER QTY</th></tr>"
                 "<tr><td>PIC9999</td><td>OLD QUOTED ROW</td><td>1</td></tr></table></blockquote></div>")
    return (f"From: {sender}\nTo: owner@example.test\nSubject: {subject}\n"
            f"Date: Tue, 8 Dec 2026 12:30:00 +0530\nContent-Type: text/html; charset=utf-8\n\n{body}\n")


def text_reply(sender, subject, lines, intro="Rates:"):
    return (f"From: {sender}\nTo: owner@example.test\nSubject: {subject}\n"
            f"Date: Tue, 8 Dec 2026 13:05:00 +0530\nContent-Type: text/plain; charset=utf-8\n\n"
            f"{intro}\n" + "\n".join(lines) + "\n\nThanks\n\nOn Tue, 8 Dec 2026 at 10:15, owner wrote:\n> PIC9999 OLD 1 7.77\n")


def write(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def gen_replies():
    sub = "RE: Request for quotation - 4 items"
    # PO 260002 cartons: PIC9201..9204 + APIC0801 + PTOC501
    a = [("PIC9201", "PRT. CARTON NOVASPRAY NASAL SPRAY", "2,700", "1.30"),
         ("PIC9202", "PRT. CARTON NOVASPRAY AZ NASAL SPRAY", "2,700", "1.30"),
         ("PIC9203", "PRT. CARTON LUMIRO 400", "4,033", "1.28"),
         ("PIC9204", "PRT. CARTON LUMIRO 200", "4,033", "1.28"),
         ("APIC0801", "PRT.CTN.OPENDEAL MINT NASAL SPRAY", "3,700", "2.80"),
         ("PTOC501", "PRT. OUTER CARTON ZENTRA 10 TABLETS", "1,400", "7.50")]
    b = [("PIC9201", "PRT. CARTON NOVASPRAY NASAL SPRAY", "2,700", "1.30"),   # tie with alpha
         ("PIC9202", "PRT. CARTON NOVASPRAY AZ NASAL SPRAY", "2,700", "1.35"),
         ("PIC9203", "PRT. CARTON LUMIRO 400", "4,033", "1.30"),
         ("PIC9204", "PRT. CARTON LUMIRO 200", "4,033", "1.26"),              # beta wins
         ("APIC0801", "PRT.CTN.OPENDEAL MINT NASAL SPRAY", "3,700", "2.80"),  # tie with alpha
         ("PTOC501", "PRT. OUTER CARTON ZENTRA 10 TABLETS", "1,400", "7.80")]
    write(os.path.join(REPLIES, "BTPO260002-alpha.eml"),
          html_reply("ALPHA CARTONS <alpha@example.test>", sub, a))
    write(os.path.join(REPLIES, "BTPO260002-beta.eml"),
          html_reply("BETA PACKAGING <beta@example.test>", sub, b))
    gamma = ["PIC9201 1.32", "PIC9202 1.31", "PIC9203 1.29", "PIC9204 1.29",
             "APIC0801 - 2.95", "PTOC501  Rs 7.60"]
    write(os.path.join(REPLIES, "BTPO260002-gamma.eml"),
          text_reply("GAMMA PRINTPACK <gamma@example.test>", sub, gamma))
    # mixed PO: only new carton item PIC9102/PIC9103 (repeat ones stay with usual vendor)
    write(os.path.join(REPLIES, "BTPO260001-beta.eml"),
          html_reply("BETA PACKAGING <beta@example.test>", sub, [
              ("PIC9102", "PRT. CARTON VELORA SYRUP 100 ML", "3,700", "1.25"),
              ("PIC9103", "PRT. INNER CARTON MEDARO OINTMENT", "10,700", "1.52")]))
    write(os.path.join(REPLIES, "BTPO260001-gamma.eml"),
          html_reply("GAMMA PRINTPACK <gamma@example.test>", sub, [
              ("PIC9102", "PRT. CARTON VELORA SYRUP 100 ML", "3,700", "1.25"),
              ("PIC9103", "PRT. INNER CARTON MEDARO OINTMENT", "10,700", "1.55")], quoted=False))
    # a decline with no rates
    write(os.path.join(REPLIES, "BTPO260005-alpha-decline.eml"),
          text_reply("ALPHA CARTONS <alpha@example.test>", sub, [], intro="Sorry, no capacity this week. Cannot quote."))


# ---- scenario manifest ------------------------------------------------------
def manifest():
    return {
        "asOf": "2026-12-14",
        "note": "All data is fake. Item codes in history are 'printed before'; others are new.",
        "history": {
            "usualVendors": {
                "PIC9101": "alpha", "FPIC0901": "gamma",
                "LAB6001": "labelworks", "LAB6002": "labelworks",
                "PIC9301": "alpha", "PIC9302": "alpha", "FPIC0902": "beta",
                "PIC8101": "alpha", "PIC8102": "beta", "PIC8103": "gamma", "PIC8104": "alpha", "PIC8105": "beta",
                "LAB5101": "labelworks", "LAB5102": "labelworks", "LAB5103": "labelworks",
            }
        },
        "artworkMissing": ["PIC9204", "LAB6105"],
        "openItemsByVendor": {"alpha": 3, "beta": 5, "gamma": 5},
        "delayDaysByVendor": {"alpha": 4, "beta": 1, "gamma": 0},
        "expectations": {
            "BTPO260001": {"items": 7, "cartons": 4, "labels": 3, "new": ["PIC9102", "PIC9103", "LAB6003"]},
            "BTPO260002": {"items": 6, "cartons": 6, "labels": 0,
                           "winners": {"PIC9201": "alpha", "PIC9202": "alpha", "PIC9203": "alpha",
                                       "PIC9204": "beta", "APIC0801": "alpha", "PTOC501": "alpha"},
                           "tieNotes": {"PIC9201": "alpha+beta tie at 1.30, alpha has fewer open items",
                                        "APIC0801": "alpha+beta tie at 2.80, alpha has fewer open items"}},
            "BTPO260003": {"items": len(label_names), "cartons": 0, "labels": len(label_names), "pages": 2},
            "BTPO260004": {"items": 4, "cartons": 4, "labels": 0, "lateVsDelivery": "10-Dec-26"},
            "BTPO260005": {"items": 4, "cartons": 2, "labels": 2},
            "BTPO260006": {"items": 12, "cartons": 8, "labels": 4, "inbox": True},
        },
    }


if __name__ == "__main__":
    for po in ALL_POS:
        build_po(po)
    gen_replies()
    write(os.path.join(ROOT, "fixtures", "scenarios.json"), json.dumps(manifest(), indent=2) + "\n")
    print("ok")
