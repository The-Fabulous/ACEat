"""Locate SAT prompts and individual responses in the original PDF, in points."""
import pymupdf


def regions(doc, page_no, number, choice):
    page = doc[page_no - 1]
    heads = [(int(s["text"].strip()), round(s["bbox"][0]), round(s["bbox"][1]))
             for b in page.get_text("dict", flags=0)["blocks"] for line in b.get("lines", [])
             for s in line["spans"] if s["color"] == 0xffffff and "Minion" in s["font"]
             and s["text"].strip().isdigit()]
    _, x, y = next(h for h in heads if h[0] == number)
    left = 36 if page_no % 2 == 0 else 54
    boxes = []
    for col in ([0, 1] if len(heads) == 1 else [int(x > 300)]):
        start = left + 279 * col
        bottom = min([h[2] - 5 for h in heads if int(h[1] > 300) == col and h[2] > y] + [735])
        boxes.append([page_no, start - 2, y + 12 if col == int(x > 300) else y - 4, start + 247, bottom])
    if choice and not any(w[4].startswith("A)") for w in page.get_text("words")):
        # Test 10, Math module 1, question 4 spans two pages.
        assert page_no == 36 and number == 4
        boxes = [[36, 34, 129, 405, 360], [37, 53, 115, 560, 530]]
    prompts, options = [], []
    for box in boxes:
        pg, l, t, r, b = box
        words = doc[pg - 1].get_text("words")
        marks = sorted((w[4][0], round(w[0]), round(w[1])) for w in words
                       if l <= w[0] < r and t <= w[1] < b and w[4][:2] in ("A)", "B)", "C)", "D)"))
        if not marks:
            prompts.append(box)
            continue
        assert ''.join(m[0] for m in marks) == 'ABCD', (pg, number, marks)
        if pg == 37 and page_no == 36:
            options = [[37, a, c, a + 215, c + 198] for c in (125, 325) for a in (69, 287)]
            continue
        assert max(m[1] for m in marks) - min(m[1] for m in marks) < 6, (pg, number, marks)
        pix = doc[pg - 1].get_pixmap(clip=pymupdf.Rect(l, t, r, b), colorspace=pymupdf.csGRAY)
        buf = pix.samples
        blank = [t + i for i in range(pix.height) if min(buf[i*pix.width:(i+1)*pix.width]) >= 185]
        cuts = []
        for i, (_, _, top) in enumerate(marks):
            # Superscripts and fractions can extend above the letter's baseline.
            floor = marks[i-1][2] + 10 if i else max(t, top - 55)
            gaps = [v for v in blank if floor <= v <= top + 2]
            wide = [v for v in gaps if v-1 in blank and v-2 in blank and v-3 in blank]
            cuts.append(max(wide) - 1 if wide else max(gaps, default=top - 2))
        cuts.append(b)
        if cuts[0] > t: prompts.append([pg, l, t, r, cuts[0]])
        options = [[pg, l, top, r, end] for top, end in zip(cuts, cuts[1:])]
    assert len(options) == (4 if choice else 0), (page_no, number)
    def trim(box):
        pg, l, t, r, b = box
        pix = doc[pg - 1].get_pixmap(clip=pymupdf.Rect(l, t, r, b), colorspace=pymupdf.csGRAY)
        pixels = pix.samples
        ink = [j for j in range(pix.height) if min(pixels[j*pix.width:(j+1)*pix.width]) < 175]
        if not ink: return None
        return [pg, l, max(t, t + ink[0] - 3), r, min(b, t + ink[-1] + 4)]
    prompts = [v for box in prompts if (v := trim(box))]
    options = [trim(box) for box in options]
    assert prompts and all(options), (page_no, number)
    return {"prompt": prompts, "choices": options}
