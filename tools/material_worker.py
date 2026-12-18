"""Process the oldest queued item. Run from repo root with python -m tools.material_worker."""
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import requests

BASE = "https://xblaxnbgeiazfeckqbbs.supabase.co"


def api(method, path, **kwargs):
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    headers = {"apikey": key, "Prefer": "return=representation"}
    if not key.startswith("sb_secret_"):
        headers["Authorization"] = "Bearer " + key
    response = requests.request(method, BASE + path, headers=headers, timeout=90, **kwargs)
    response.raise_for_status()
    return response


def claim():
    table = "/rest/v1/materials"
    rows = api("GET", table + "?status=eq.queued&order=created_at&limit=1").json()
    if not rows:
        return None
    rows = api("PATCH", table + "?id=eq." + rows[0]["id"] + "&status=eq.queued",
               json={"status": "running", "started_at": datetime.now(timezone.utc).isoformat()}).json()
    return rows[0] if rows else None


def download(directory, uid, name):
    target = directory / (name + ".pdf")
    with api("GET", f"/storage/v1/object/authenticated/aceat-materials/{uid}/{name}.pdf", stream=True) as res:
        with target.open("wb") as file:
            for block in res.iter_content(262144):
                file.write(block)
                if file.tell() > 52428800:
                    raise ValueError("File too large")
    with target.open("rb") as file:
        if file.read(5) != b"%PDF-":
            raise ValueError("Invalid file")
    return target


def split_modules(paper):
    groups = []
    for index, page in enumerate(paper):
        if abs(page.rect.width - 612) > 1 or abs(page.rect.height - 792) > 1:
            raise ValueError("Expected US Letter")
        numbers = sorted(int(span["text"].strip())
                         for block in page.get_text("dict", flags=0)["blocks"]
                         for line in block.get("lines", []) for span in line["spans"]
                         if span["color"] == 0xffffff and "Minion" in span["font"]
                         and span["text"].strip().isdigit())
        for number in numbers:
            if number == 1:
                groups.append([])
            if not groups or number != len(groups[-1]) + 1:
                raise ValueError("Invalid numbering")
            groups[-1].append(index + 1)
    if list(map(len, groups)) != [33, 33, 27, 27]:
        raise ValueError("Unsupported SAT layout")
    return groups


def build_exam(paper, scoring, uid, title):
    from .prepare_practice_exams import answer_columns, score_ranges, regions
    if len(scoring) != 5 or len(paper) > 150:
        raise ValueError("Unsupported edition")
    keys = answer_columns(scoring[3])
    result = dict(format="aceat.paper-exam.v1", revision=1, id=uid, title=title,
                  page_count=len(paper), scoring=score_ranges(scoring[4]), modules=[])
    for i, pages in enumerate(split_modules(paper)):
        section, label = ("reading", "Reading & Writing") if i < 2 else ("math", "Math")
        n = i % 2 + 1
        module = dict(id=f"{section}-{n}", section=section, title=f"{label} · Модуль {n}", questions=[])
        for q, (page, key) in enumerate(zip(pages, keys[i], strict=True), 1):
            choice = len(key) == 1 and key[0] in ("A", "B", "C", "D")
            if not choice and i < 2:
                raise ValueError("Invalid reading key")
            module["questions"].append(dict(number=q, page=page, answers=key,
                type="choice" if choice else "number", regions=regions(paper, page, q, choice)))
        result["modules"].append(module)
    return result


def process(job, directory):
    import pymupdf
    uid = "upload-" + job["id"]
    path = download(directory, job["id"], "paper")
    with pymupdf.open(path) as paper:
        pages = len(paper)
        if paper.needs_pass or pages > 2000:
            raise ValueError("Unsupported PDF")
        if job["kind"] == "exam":
            key = download(directory, job["id"], "scoring")
            with pymupdf.open(key) as scoring:
                data = build_exam(paper, scoring, uid, job["title"])
            data["source_sha256"] = {name: hashlib.sha256(file.read_bytes()).hexdigest()
                                     for name, file in (("paper", path), ("scoring", key))}
            return dict(result=data, pages=pages)
    from .library import import_pdf, ROOT
    entry = import_pdf(path, dict(id=uid, title=job["title"], subject=job["subject"],
                       mode="contents", start_page=job["first_page"], end_page=job["last_page"]))
    data = json.loads((ROOT / entry["book_path"]).read_text(encoding="utf-8"))
    return dict(result=data, pages=pages, chapters=len(data["chapters"]))


def main():
    for name in ("OPENAI_BASE_URL", "GEMMA_MODEL"):
        if not os.environ.get(name):
            os.environ.pop(name, None)
    job = claim()
    if not job:
        print("Queue empty")
        return
    table = "/rest/v1/materials?id=eq." + job["id"] + "&status=eq.running"
    try:
        with TemporaryDirectory() as folder:
            result = process(job, Path(folder))
        api("PATCH", table, json=dict(status="ready", **result))
    except Exception as error:
        message = ("Проверь формат варианта и ключей SAT (120 заданий, 5 страниц ключей)."
                   if job["kind"] == "exam" else "Проверь текст оглавления, диапазон страниц и настройки ИИ.")
        api("PATCH", table, json={"status": "failed", "error": message + " (" + type(error).__name__ + ")"})
        raise SystemExit("Processing failed: " + type(error).__name__) from None


if __name__ == "__main__":
    main()
