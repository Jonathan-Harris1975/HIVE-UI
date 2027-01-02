import runpy
import json, subprocess, sys, tempfile, unittest
from pathlib import Path
from schema_contract import schema_errors
SCRIPT=Path(__file__).with_name("emit_lifecycle_evidence.py")
class EvidenceTests(unittest.TestCase):
 def test_private_scan_requires_boundary_and_full_scan(self):
  helpers=runpy.run_path(str(SCRIPT))
  partial=helpers["private_api_security_status"]("pass","unknown",53124678343)
  self.assertEqual(helpers["security_coverage_status"]("RAMS",False,"unknown",partial),"unknown")
  complete=helpers["private_api_security_status"]("pass","pass",53125020189)
  self.assertEqual(helpers["security_coverage_status"]("RAMS",False,"unknown",complete),"pass")
  self.assertEqual(complete["evidenceRunId"],"53125020189")
  self.assertEqual(complete["scope"],"isolated fixture; not live ingress evidence")
  self.assertEqual(helpers["security_coverage_status"]("HIVE-UI",False,"unknown",complete),"unknown")
  self.assertEqual(helpers["security_coverage_status"]("RAMS",True,"unknown",complete),"unknown")
  self.assertEqual(helpers["security_coverage_status"]("RAMS",True,"pass",complete),"pass")
 def test_private_evidence_is_exact_sha_and_excludes_pull_requests(self):
  helpers=runpy.run_path(str(SCRIPT)); sha="a"*40
  def run(run_id,head_sha=sha,event="workflow_dispatch",number=1):
   return {"id":run_id,"head_sha":head_sha,"head_branch":"main","head_repository":{"full_name":"Jonathan-Harris1975/RAMS"},"path":".github/workflows/ci.yml","event":event,"status":"completed","conclusion":"success","run_number":number}
  def job(scan):
   return {"jobs":[{"id":9,"head_sha":sha,"name":"Docker runtime and API smoke","status":"completed","conclusion":"success","steps":[{"name":"Boot API and verify isolated private security boundary","status":"completed","conclusion":"success"},{"name":"Run isolated ZAP full scan","status":"completed","conclusion":scan}]}]}
  selected=helpers["private_api_evidence_from_runs"](sha,"Jonathan-Harris1975/RAMS","main",[run(53124678343,number=1),run(53125020189,number=2),run(53199999999,head_sha="b"*40,number=3),run(53199999998,event="pull_request",number=4)],lambda item:job("skipped" if item["id"]==53124678343 else "success"))
  self.assertEqual((selected["boundary"],selected["isolatedFullScan"],selected["evidenceRunId"]),("pass","pass","53125020189"))
  partial=helpers["private_api_evidence_from_runs"](sha,"Jonathan-Harris1975/RAMS","main",[run(53124678343)],lambda _item:job("skipped"))
  self.assertEqual((partial["boundary"],partial["isolatedFullScan"],partial["evidenceRunId"]),("pass","unknown",None))
 def test_unknowns_are_not_green_and_no_secret_values_are_emitted(self):
  with tempfile.TemporaryDirectory() as d:
   out=Path(d)/"evidence.json"
   subprocess.run([sys.executable,str(SCRIPT),"--repository","Example","--head-sha","a"*40,"--trigger-actor","bot","--output",str(out)],check=True,capture_output=True,text=True)
   row=json.loads(out.read_text())
   self.assertEqual(row["final_state"],"UNKNOWN")
   self.assertEqual(row["ci_gate"],"unknown")
   helpers = runpy.run_path(str(SCRIPT))
   self.assertEqual(helpers["result_status"]({"status": "completed", "conclusion": "skipped"}), "unknown")
   self.assertEqual(helpers["result_status"]({"status": "completed", "conclusion": "failure"}), "fail")
   self.assertEqual(helpers["result_status"]({"status": "requested"}), "running")
   self.assertEqual(helpers["combine_statuses"](["pass", "unknown"]), "unknown")
   self.assertEqual(helpers["combine_statuses"](["pass", "fail"]), "fail")
   self.assertEqual(row["repair_attempts"],0)
   self.assertNotIn("token",json.dumps(row).lower())
   schema=json.loads((SCRIPT.parent.parent/"schemas"/"lifecycle-evidence.schema.json").read_text())
   self.assertTrue(set(schema["required"]).issubset(row))
   self.assertTrue(set(row).issubset(schema["properties"]))
   self.assertEqual(row["schema_version"], 2)
   self.assertEqual(row["maintenance_events"], [])
   self.assertFalse(row["maintenance_collection"]["complete"])
 def test_invalid_sha_is_rejected(self):
  with tempfile.TemporaryDirectory() as d:
   result=subprocess.run([sys.executable,str(SCRIPT),"--repository","Example","--head-sha","bad","--output",str(Path(d)/"e.json")],capture_output=True,text=True)
   self.assertNotEqual(result.returncode,0)
 def test_private_evidence_normalizes_non_pass_and_missing_run_id(self):
  helpers=runpy.run_path(str(SCRIPT))
  for boundary,scan,run_id in (("pass","unknown",53124678343),("fail","fail","123"),("unknown","unknown","456"),("pass","pass",None),("pass","pass","invalid"),("pass","pass","")):
   evidence=helpers["private_api_security_status"](boundary,scan,run_id)
   self.assertEqual(evidence["evidenceRunId"],None)
   self.assertEqual(evidence["scope"],"not collected")
   if boundary == "pass" and scan == "pass":
    self.assertEqual(evidence["isolatedFullScan"],"unknown")
  complete=helpers["private_api_security_status"]("pass","pass","53125020189")
  self.assertEqual((complete["evidenceRunId"],complete["scope"]),("53125020189","isolated fixture; not live ingress evidence"))
  no_run=helpers["private_api_security_status"]("pass","pass",None)
  self.assertEqual(helpers["security_coverage_status"]("RAMS",False,"unknown",no_run),"unknown")
 def test_lifecycle_schema_contract_rejects_fixture_cosplay(self):
  schema=json.loads((SCRIPT.parent.parent/"schemas"/"lifecycle-evidence.schema.json").read_text())
  with tempfile.TemporaryDirectory() as d:
   out=Path(d)/"evidence.json"
   subprocess.run([sys.executable,str(SCRIPT),"--repository","Example","--head-sha","a"*40,"--trigger-actor","bot","--output",str(out)],check=True,capture_output=True,text=True)
   row=json.loads(out.read_text())
  self.assertEqual(schema_errors(row,schema),[])
  def replace(private):
   copy=json.loads(json.dumps(row)); copy["private_api_security"]=private; return copy
  cosplay=replace({"boundary":"fail","isolatedFullScan":"fail","evidenceRunId":"12345","scope":"isolated fixture; not live ingress evidence"})
  self.assertTrue(schema_errors(cosplay,schema))
  clean=replace({"boundary":"fail","isolatedFullScan":"fail","evidenceRunId":None,"scope":"not collected"})
  self.assertEqual(schema_errors(clean,schema),[])
  complete=replace({"boundary":"pass","isolatedFullScan":"pass","evidenceRunId":"53125020189","scope":"isolated fixture; not live ingress evidence"})
  self.assertEqual(schema_errors(complete,schema),[])
  no_run=replace({"boundary":"pass","isolatedFullScan":"pass","evidenceRunId":None,"scope":"not collected"})
  self.assertTrue(schema_errors(no_run,schema))
  helpers=runpy.run_path(str(SCRIPT))
  for boundary in helpers["STATUSES"]:
   for scan in helpers["STATUSES"]:
    for run_id in (None,"invalid","12345"):
     emitted=replace(helpers["private_api_security_status"](boundary,scan,run_id))
     self.assertEqual(schema_errors(emitted,schema),[],(boundary,scan,run_id))
if __name__=="__main__": unittest.main()
