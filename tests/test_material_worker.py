import unittest
from types import SimpleNamespace
from unittest.mock import patch, Mock

from tools import material_worker as worker


class Page:
    rect = SimpleNamespace(width=612, height=792)

    def __init__(self, numbers):
        self.numbers = numbers

    def get_text(self, *args, **kwargs):
        spans = [dict(text=str(n), font="MinionPro", color=0xffffff) for n in self.numbers]
        return {"blocks": [{"lines": [{"spans": spans}]}]}


class MaterialTests(unittest.TestCase):
    def test_module_breaks_do_not_depend_on_pdf_page_counts(self):
        for step in (2, 3, 5):
            paper = []
            for count in (33, 33, 27, 27):
                paper.append(Page([]))
                for start in range(1, count+1, step):
                    paper.append(Page(range(start, min(count+1, start+step))))
            modules = worker.split_modules(paper)
            self.assertEqual([len(m) for m in modules], [33, 33, 27, 27])
            self.assertEqual(modules[0][0], 2)
            self.assertEqual(modules[-1][-1], len(paper))

    def test_missing_question_is_rejected(self):
        with self.assertRaises(ValueError):
            worker.split_modules([Page([1, 2, 4])])

    @patch.object(worker, "api")
    def test_claim_lost_race(self, api):
        api.side_effect = [Mock(**{"json.return_value": [{"id":"x"}]}),
                           Mock(**{"json.return_value": []})]
        self.assertIsNone(worker.claim())
        self.assertIn("status=eq.queued", api.call_args.args[1])

    @patch.object(worker, "claim", return_value={"id":"x","kind":"exam"})
    @patch.object(worker, "process")
    @patch.object(worker, "api")
    def test_success_stops_at_preview(self, api, process, claim):
        process.return_value = {"result": {"id":"upload-x"}, "pages": 56}
        worker.main()
        self.assertEqual(api.call_args.kwargs["json"]["status"], "ready")

    @patch.object(worker, "claim", return_value={"id":"x","kind":"book"})
    @patch.object(worker, "process", side_effect=ValueError("private data"))
    @patch.object(worker, "api")
    def test_failure_does_not_leak_document(self, api, process, claim):
        with self.assertRaises(SystemExit):
            worker.main()
        row = api.call_args.kwargs["json"]
        self.assertEqual(row["status"], "failed")
        self.assertNotIn("private data",row["error"])
