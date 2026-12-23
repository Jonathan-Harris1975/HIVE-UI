"""Offline lifecycle, fresh browser and exact target tests, with no live credentials."""
import os
import runpy
import unittest
import time
from pathlib import Path
from unittest.mock import patch, Mock

with patch.dict(os.environ,{"HIVE_BROWSER_PUBLIC_HTTPS":"on","HIVE_BROWSER_RELAY_TOKEN":"x"*48,"HIVE_BROWSER_RELAY_LEASE":"y"*48}):
    runtime=runpy.run_path(str(Path(__file__).with_name("github-runner.py")))
Browser=runtime["Browser"]

def fixture():
    b=Browser.__new__(Browser)
    b.agent_mode="fresh"
    b.agent_origin=None
    b.agent_ticket=None
    b.agent_click_ticket=None
    b.agent_search_url=None
    b.agent_steps=0
    b.agent_visited=set()
    b.navigate=Mock()
    return b

class AgentPolicyTests(unittest.TestCase):
    def test_private_and_mutating_urls_fail(self):
        for url in ("https://localhost/","https://127.0.0.1/","https://login.example.com/",
                    "https://example.com/account","https://example.com/log-in","https://example.com/%64elete",
                    "https://example.com/path?secret=abc","https://example.com/#x","https://user:pass@example.com/",
                    "https://example.com/checkout","https://example.com/admin"):
            with self.assertRaises(ValueError,msg=url):Browser.public_agent_url(url)
        with self.assertRaises(ValueError):Browser.public_agent_url("https://other.example.com/","https://example.com")

    def test_task_can_only_start_once_in_fresh_session(self):
        b=fixture()
        b.agent_start({"url":"https://example.com/docs"})
        self.assertEqual(b.agent_mode,"running")
        b.navigate.assert_called_once_with({"url":"https://example.com/docs"},agent=True)
        b.end_agent()
        with self.assertRaises(ValueError):b.agent_start({"url":"https://example.com/docs"})
        self.assertEqual(b.agent_mode,"manual")

    def test_review_ticket_is_not_replayable_and_binds_to_current_document(self):
        b=fixture()
        b.agent_mode="running"; b.agent_origin="https://example.com"; b.agent_steps=1
        b.agent_ticket=("a"*48,7,"https://example.com/docs",time.monotonic()+30,[],[
            {"id":"c1","index":0,"kind":"click","label":"Show more"}],None)
        b.tab=Mock(side_effect=lambda method,*args: {"frameTree":{"frame":{"url":"https://example.com/docs"}}} if method=="Page.getFrameTree" else {"result":{"value":True}})
        review=b.agent_review_click({"ticket":"a"*48,"id":"c1"})
        self.assertEqual(review["label"],"Show more")
        self.assertNotEqual(review["ticket"],"a"*48)
        self.assertIsNone(b.agent_ticket)
        self.assertEqual(b.agent_steps,1)
        b.agent_approve_click({"ticket":review["ticket"]})
        self.assertEqual(b.agent_steps,2)
        with self.assertRaises(ValueError):b.agent_approve_click({"ticket":review["ticket"]})
        self.assertEqual(b.agent_steps,2)

    def test_manual_sign_in_handoff_resumes_only_in_reviewed_mode_and_preserves_budget(self):
        b=fixture()
        b.agent_start({"url":"https://example.com/docs"})
        b.end_agent()
        b.tab=Mock(return_value={"frameTree":{"frame":{"url":"https://example.com/account"}}})
        with self.assertRaises(ValueError):b.agent_start({"url":"https://example.com/account"})
        self.assertEqual(b.agent_steps,1)
        b.agent_resume_reviewed({})
        self.assertEqual(b.agent_mode,"reviewed")
        self.assertEqual(b.agent_steps,2)
        b.end_agent()
        b.agent_steps=6
        with self.assertRaises(ValueError):b.agent_resume_reviewed({})

    def test_exact_field_review_and_insert_requires_one_use_token(self):
        b=fixture();b.agent_mode="reviewed";b.agent_origin="https://example.com";b.agent_steps=2
        b.agent_ticket=("a"*48,7,"https://example.com/account",time.monotonic()+30,[],[
            {"id":"c1","index":0,"kind":"fill","label":"Draft title"}],None)
        b.tab=Mock(side_effect=lambda method,*args: {"frameTree":{"frame":{"url":"https://example.com/account"}}} if method=="Page.getFrameTree" else {"result":{"value":True}})
        approval=b.agent_review_fill({"ticket":"a"*48,"id":"c1","text":"Synthetic draft"})
        self.assertEqual(approval["text"],"Synthetic draft")
        self.assertEqual(b.agent_steps,2)
        with self.assertRaises(ValueError):b.agent_approve_click({"ticket":"b"*48})
        with self.assertRaises(ValueError):b.agent_approve_click({"ticket":approval["ticket"]})
        self.assertEqual(b.agent_steps,2)
        b.agent_ticket=("a"*48,7,"https://example.com/account",time.monotonic()+30,[],[
            {"id":"c1","index":0,"kind":"fill","label":"Draft title"}],None)
        approval=b.agent_review_fill({"ticket":"a"*48,"id":"c1","text":"Synthetic draft"})
        b.agent_approve_click({"ticket":approval["ticket"]})
        self.assertEqual(b.agent_steps,3)
        with self.assertRaises(ValueError):b.agent_approve_click({"ticket":approval["ticket"]})

    def test_stop_invalidates_all_live_tickets(self):
        b=fixture()
        b.agent_ticket="synthetic";b.agent_click_ticket="synthetic"
        b.end_agent()
        self.assertIsNone(b.agent_ticket);self.assertIsNone(b.agent_click_ticket)

    def test_stale_link_never_navigates(self):
        b=fixture();b.agent_mode="running";b.agent_origin="https://example.com";b.agent_steps=1
        b.agent_ticket=("a"*48,7,"https://example.com/docs",time.monotonic()+30,[
            {"id":"1","label":"Guide","target":"https://example.com/guide","index":0}],[],None)
        b.tab=Mock(return_value={"frameTree":{"frame":{"url":"https://example.com/changed"}}})
        with self.assertRaises(ValueError):b.agent_follow({"ticket":"a"*48,"id":"1"})
        b.navigate.assert_not_called()

if __name__=="__main__":unittest.main()
